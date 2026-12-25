import { execFile, spawn } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import semver from 'semver'
import { fixtureEnv, matchesHost, pnpmStore, readJson, record, withFixture } from './compat-runtime.ts'
import type { Runtime } from './compat-runtime.ts'
import { supportRange } from './project-versions.ts'

const exec = promisify(execFile)
export const WORKFLOW_MARKER = 'cli-web-smoke'
const namePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/

export interface Target {
  project: string
  name: string
  version: string
  range: string
  web: boolean
  spec: string
  commit: string | null
  mode: 'local-directory' | 'git-distribution'
}

async function verifyLocalFile(dir: string, file: unknown, label: string): Promise<void> {
  if (typeof file !== 'string' || !file || isAbsolute(file)) throw Error('Invalid ' + label + ' in ' + dir)
  const entry = await realpath(resolve(dir, file))
  const rel = relative(dir, entry)
  if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel) || !(await stat(entry)).isFile()) {
    throw Error('Expected ' + label + ' inside ' + dir)
  }
}

function runtimeExport(value: unknown): unknown {
  return typeof value === 'string' ? value : record(value).default ?? record(value).import ?? record(value).require
}

export async function readTarget(project: string, spec?: string): Promise<Target> {
  const dir = await realpath(project)
  const manifest = record(await readJson(join(dir, 'package.json')))
  const { name, version } = manifest
  if (typeof name !== 'string' || !namePattern.test(name)) throw Error('Invalid plugin name in ' + dir)
  if (typeof version !== 'string' || !semver.valid(version)) throw Error('Invalid plugin version in ' + dir)
  const range = supportRange(manifest)
  const dsh = record(manifest.dsh)
  const exports = record(manifest.exports)
  const web = record(dsh.client).platform === 'web'
  if (Object.hasOwn(dsh, 'client') && !web) throw Error('Expected dsh.client.platform: web in ' + dir)
  const commitFromSpec = spec?.match(/^git\+https:\/\/[^#\s]+#[0-9a-f]{40}$/i)?.[0].split('#')[1]
  if (spec && !commitFromSpec) throw Error('--spec must be a git+https installation URL pinned to a full commit')
  if (!spec) {
    await verifyLocalFile(dir, runtimeExport(exports['.'] ?? manifest.exports) ?? manifest.main, 'host entry')
    await verifyLocalFile(dir, record(dsh.bundle).patch, 'bundle patch')
    if (web) await verifyLocalFile(dir, runtimeExport(exports['./client']), 'browser entry')
  }
  let commit = commitFromSpec ?? null
  if (!spec) {
    try {
      const { stdout } = await exec('git', ['-C', dir, 'rev-parse', 'HEAD'], { timeout: 4000 })
      commit = stdout.trim()
    } catch { /* Local fixtures may not be Git repositories. */ }
  }
  return { project: dir, name, version, range, web, spec: spec ?? dir, commit, mode: spec ? 'git-distribution' : 'local-directory' }
}

export interface Stage {
  stage: string
  status: 'pass' | 'fail'
  detail?: string
}

export interface Result {
  schemaVersion: 1
  evidence: typeof WORKFLOW_MARKER
  status: 'pass' | 'fail' | 'not-applicable'
  platform: NodeJS.Platform
  arch: string
  node: string
  dsh: string
  runtime?: string
  plugin: string
  version: string
  declaredRange: string
  commit: string | null
  sourceDirty?: boolean
  installMode: Target['mode']
  startedAt: string
  stages: Stage[]
}

export function row(target: Target, version: string): Result {
  return { schemaVersion: 1, evidence: WORKFLOW_MARKER, status: 'fail', platform: process.platform, arch: process.arch,
    node: process.versions.node, dsh: version, plugin: target.name, version: target.version, declaredRange: target.range,
    commit: target.commit, installMode: target.mode, startedAt: new Date().toISOString(), stages: [] }
}

export function redact(value: string): string {
  return value.replace(/(token=)[^&\s]+/gi, '$1[redacted]')
    .replace(/((?:set-cookie|cookie|authorization)\s*:\s*)[^\r\n]+/gi, '$1[redacted]')
}

export function diagnostic(error: unknown): string {
  const err = error as { stderr?: string; stdout?: string; message?: string }
  return redact((err.stderr?.trim() || err.stdout?.trim() || err.message || String(error)).slice(-2400))
}

async function bootCheck(runtime: Runtime, env: NodeJS.ProcessEnv, cwd: string, target: Target): Promise<void> {
  const child = spawn(process.execPath, [runtime.entry, 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
  })
  let log = ''
  let spawnError: Error | undefined
  child.once('error', (error) => { spawnError = error })
  const append = (data: Buffer) => { log = (log + data.toString()).slice(-131_072) }
  child.stdout.on('data', append)
  child.stderr.on('data', append)
  const closed = new Promise<void>((accept) => child.once('close', () => accept()))
  let stopped = false
  closed.then(() => { stopped = true }).catch(() => {})
  try {
    const until = Date.now() + 45_000
    let url: string | undefined
    while (Date.now() < until) {
      if (spawnError) throw spawnError
      if (stopped) throw Error('Web host exited before startup: ' + redact(log).slice(-1800))
      url = log.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/)?.[0]
      if (url) break
      await delay(120)
    }
    if (!url) throw Error('No Web launch URL: ' + redact(log).slice(-1800))
    const launch = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) })
    const cookie = launch.headers.getSetCookie().map((header) => header.split(';', 1)[0]).join('; ')
    if (!cookie) throw Error('Web launch did not issue a session cookie (HTTP ' + launch.status + ')')
    await launch.body?.cancel()
    const page = await fetch(new URL('/', url), { headers: { cookie }, redirect: 'manual', signal: AbortSignal.timeout(8000) })
    if (page.status !== 200) throw Error('Web returned HTTP ' + page.status)
    const html = await page.text()
    if (target.web && !html.includes(target.name) && !html.includes(encodeURIComponent(target.name))) {
      throw Error('HTML did not reference the declared client entry: ' + target.name)
    }
    const bad = /failed to load|ERR_MODULE_NOT_FOUND|Cannot find package|UnsupportedBundlePlatform/i.exec(log)
    if (bad) throw Error('Host loader reported an error: ' + redact(log).slice(-1800))
  } finally {
    if (child.pid) {
      const pid = child.pid
      if (process.platform === 'win32') {
        if (!stopped) {
          try { await exec('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { timeout: 6000, env }) }
          catch { child.kill() }
        }
      } else {
        const signalGroup = (signal: NodeJS.Signals) => {
          try { process.kill(-pid, signal) }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
        }
        signalGroup('SIGTERM')
        await Promise.race([closed, delay(1000, undefined, { ref: false })])
        if (!stopped) signalGroup('SIGKILL')
      }
      await Promise.race([closed, delay(4000, undefined, { ref: false })])
      if (!stopped) throw Error('Owned Web process did not exit')
    }
  }
}

async function activeBundles(file: string): Promise<unknown[]> {
  const manifest = record(await readJson(file))
  const bundles = record(record(manifest.dsh).profile).bundles
  if (!Array.isArray(bundles)) throw Error('Expected a DSH Web profile manifest')
  return bundles
}

// pnpm remove accepts these switches only as configuration options.
export function pnpmFlags(verb: 'add' | 'remove', offline: boolean): string[] {
  const flags = ['ignore-scripts']
  if (offline) flags.push('offline')
  return flags.map(name => verb === 'remove' ? `--config.${name}=true` : `--${name}`)
}

export async function runSmoke(root: string, runtime: Runtime, target: Target, offline: boolean): Promise<Result> {
  const result = row(target, runtime.version)
  result.runtime = runtime.entry
  if (target.mode === 'local-directory' && target.commit) {
    const { stdout } = await exec('git', ['-C', target.project, 'status', '--porcelain'], { timeout: 6000 })
    result.sourceDirty = Boolean(stdout.trim())
  }
  try {
    await withFixture(root, async (dir) => {
      const env = fixtureEnv(root, dir, offline)
      const run = (list: string[]) => exec(process.execPath, [runtime.entry, ...list], {
        env, cwd: dir, timeout: 420_000, maxBuffer: 16 * 1024 * 1024,
      })
      const profile = join(env.DSH_HOME!, 'profiles', 'web')
      const manifest = join(profile, 'package.json')
      const plugin = (verb: 'add' | 'remove', spec: string) => run(['plugin', '--profile', 'web', verb, spec,
        '--store-dir', pnpmStore(root), ...pnpmFlags(verb, offline), '--reporter=append-only',
        '--config.manage-package-manager-versions=false'])
      const stage = async (name: string, act: () => Promise<void>): Promise<boolean> => {
        try { await act(); result.stages.push({ stage: name, status: 'pass' }); return true }
        catch (error) { result.stages.push({ stage: name, status: 'fail', detail: diagnostic(error) }); return false }
      }
      const added = await stage('install', async () => {
        await plugin('add', target.spec)
        if (!(await activeBundles(manifest)).includes(target.name)) throw Error('Plugin absent from the active Web bundles: ' + target.name)
        const installed = record(await readJson(join(profile, 'node_modules', target.name, 'package.json')))
        if (installed.name !== target.name || typeof installed.version !== 'string') throw Error('Unexpected installed package identity')
        result.version = installed.version
        const installedRange = record(installed.engines).dsh
        if (typeof installedRange !== 'string' || !matchesHost(runtime.version, installedRange)) {
          throw Error('Installed plugin declaration excludes DSH ' + runtime.version)
        }
        result.declaredRange = installedRange
      })
      if (!added) return
      const configContains = async () => {
        const output = (await run(['--profile', 'web', '--dump-config'])).stdout
        return output.split('\n').some(line => /^\s*(?:-\s+)?(?:id|name):\s+/.test(line) &&
          line.replace(/^.*?:\s+/, '').trim().replace(/^(["'])(.*)\1$/, '$2') === target.name)
      }
      const configured = await stage('config', async () => {
        if (!await configContains()) throw Error('Resolved Cordis configuration did not contain ' + target.name)
      })
      if (configured) await stage('boot', () => bootCheck(runtime, env, dir, target))
      await stage('remove', async () => {
        await plugin('remove', target.name)
        if ((await activeBundles(manifest)).includes(target.name) || await configContains()) {
          throw Error('Plugin remains active after removal')
        }
      })
    })
  } catch (error) { result.stages.push({ stage: 'test-slot', status: 'fail', detail: diagnostic(error) }) }
  if (result.stages.length === 4 && result.stages.every(stage => stage.status === 'pass')) result.status = 'pass'
  return result
}
