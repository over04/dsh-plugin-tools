#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { browserCache, cacheRoot, corepackHome, ensureRuntime, exactVersion, fixtureEnv, matchesHost, pnpmStore, toolchain, useSlot } from './compat-runtime.ts'
import { diagnostic, readTarget, row, runSmoke } from './compat-smoke.ts'
import { markdownReport } from './compat-report.ts'
import { projectVersions, readManifest, supportBadge, supportRange } from './project-versions.ts'
import type { Result } from './compat-smoke.ts'

const usage = 'DSH compatibility runner (Node.js 24+)\n\n' +
  '  dsh-plugin-tools compat doctor\n' +
  '  dsh-plugin-tools compat ensure --version <version> [--offline | --adopt-package <package.json>]\n' +
  '  dsh-plugin-tools compat exec --version <version> [--offline] -- node <test arguments>\n' +
  '  dsh-plugin-tools compat run [--plugin <directory>] [--versions <v1,v2>]\n' +
  '                    [--offline] [--allow-outside-range] [--out <new-jsonl-file>]\n' +
  '                    [--spec git+https://<repository>#<full-sha> (one plugin, online)]\n' +
  '  dsh-plugin-tools compat badge [--plugin <directory>]\n' +
  '  dsh-plugin-tools compat report <matrix.jsonl> [--plugin <package>]\n\n' +
  'Set DSH_COMPAT_ROOT once (absolute path) to move the shared cache.\n'

export function versionsOf(csv: string): string[] {
  if (!csv.trim()) throw Error('At least one exact version is required')
  return [...new Set(csv.split(',').map((version) => exactVersion(version.trim())))]
}

async function outputPath(root: string, out?: string): Promise<string> {
  if (out) return resolve(process.env.INIT_CWD ?? process.cwd(), out)
  const dir = join(root, 'results')
  await mkdir(dir, { recursive: true })
  return join(await mkdtemp(join(dir, new Date().toISOString().slice(0, 10) + '-')), 'matrix.jsonl')
}

async function showDoctor(root: string): Promise<void> {
  console.log('cache:', root)
  console.log('toolchain:', toolchain)
  console.log('pnpm store:', pnpmStore(root))
  console.log('Corepack cache:', corepackHome(root))
  console.log('Playwright cache:', browserCache())
  const dir = join(root, 'runtimes', 'cli', toolchain)
  let files: Dirent[]
  try { files = await readdir(dir, { withFileTypes: true }) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; files = [] }
  for (const version of files.filter(file => file.isDirectory() && !file.name.startsWith('.')).map(file => file.name).sort()) {
    try { const ready = await ensureRuntime(root, version, { offline: true }); console.log(ready.cache, version, ready.entry) }
    catch (error) { console.log('INVALID', version, diagnostic(error)) }
  }
  if (files.length === 0) console.log('No registered DSH CLI versions')
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv
  if (!command || command === '--help' || command === '-h' || (args.length === 1 && ['--help', '-h'].includes(args[0]))) {
    console.log(usage)
    return 0
  }
  const cwd = process.env.INIT_CWD ?? process.cwd()
  if (command === 'badge') {
    const { values } = parseArgs({ args, options: { plugin: { type: 'string' } } })
    console.log(supportBadge(supportRange(await readManifest(resolve(cwd, values.plugin ?? '.')))))
    return 0
  }
  if (command === 'report') {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { plugin: { type: 'string' } } })
    if (positionals.length !== 1) throw Error('report requires one matrix.jsonl file')
    process.stdout.write(markdownReport(await readFile(resolve(cwd, positionals[0]), 'utf8'), values.plugin))
    return 0
  }
  const root = cacheRoot()
  if (command === 'doctor' && args.length === 0) { await showDoctor(root); return 0 }
  if (command === 'ensure') {
    const { values } = parseArgs({ args, options: {
      version: { type: 'string' }, offline: { type: 'boolean' }, 'adopt-package': { type: 'string' },
    } })
    if (!values.version) throw Error('ensure requires --version')
    const packagePath = values['adopt-package'] && resolve(cwd, values['adopt-package'])
    const runtime = await ensureRuntime(root, values.version, { offline: values.offline, adoptPackage: packagePath })
    console.log(runtime.cache, runtime.version, runtime.entry)
    return 0
  }
  if (command === 'exec') {
    const separator = args.indexOf('--')
    if (separator < 0 || args[separator + 1] !== 'node' || !args[separator + 2]) {
      throw Error('exec requires --version VERSION -- node <test arguments>')
    }
    const { values } = parseArgs({ args: args.slice(0, separator), options: {
      version: { type: 'string' }, offline: { type: 'boolean' },
      set: { type: 'string', multiple: true },
    } })
    if (!values.version) throw Error('exec requires --version VERSION')
    const extra: NodeJS.ProcessEnv = {}
    for (const spec of values.set ?? []) {
      const name = spec.split('=', 1)[0]
      if (!['DSH_TEST_BROWSER', 'DSH_TEST_DEVICE', 'DSH_PLUGIN_SPEC', 'BROWSER_EXECUTABLE', 'WEBKIT_EXECUTABLE',
        'DSH_SSH_PACKAGE', 'DSH_SSH_MODULE_ROOT', 'DSH_VERIFY_GATEWAY_UI', 'DSH_WEB_LOCALE', 'DSH_TERMINAL_KEYS', 'BETTER_SIDEBAR'].includes(name) || !spec.includes('=')) {
        throw Error('Unknown fixture option: ' + name)
      }
      extra[name] = spec.slice(name.length + 1)
    }
    const runtime = await ensureRuntime(root, values.version, { offline: values.offline })
    console.log(runtime.cache, runtime.version, runtime.entry)
    return useSlot(root, async (dir) => {
      const env = { ...fixtureEnv(root, dir, values.offline ?? false), ...extra,
        DSH_CLI: runtime.entry, DSH_INSTALL_DIR: runtime.packageDir, DSH_PREFIX: runtime.packageDir,
        DSH_TEST_STORE: pnpmStore(root), DSH_PNPM_STORE: pnpmStore(root), DSH_TEST_SLOT: dir }
      return new Promise<number>((accept, reject) => {
        const child = spawn(process.execPath, args.slice(separator + 2), { cwd, env, stdio: 'inherit' })
        child.once('error', reject)
        child.once('close', (code) => accept(code ?? 1))
      })
    })
  }
  if (command !== 'run') throw Error('Unknown command: ' + command)
  const { values } = parseArgs({ args, options: {
    versions: { type: 'string' }, plugin: { type: 'string', multiple: true }, spec: { type: 'string' },
    offline: { type: 'boolean' }, out: { type: 'string' }, 'allow-outside-range': { type: 'boolean' },
  } })
  const explicitVersions = values.versions === undefined ? undefined : versionsOf(values.versions)
  const paths = values.plugin ?? ['.']
  if (values.spec && (paths.length !== 1 || values.offline)) throw Error('--spec needs one --plugin and online mode')
  const targets = await Promise.all(paths.map(path => readTarget(resolve(cwd, path), values.spec)))
  if (new Set(targets.map(target => target.project)).size !== targets.length) throw Error('Duplicate plugin directories')
  const plan = new Map(await Promise.all(targets.map(async target => [target.project,
    explicitVersions ?? await projectVersions(await readManifest(target.project), 'web', values.offline),
  ] as const)))
  const versions = [...new Set([...plan.values()].flat())]
  const output = await outputPath(root, values.out)
  await writeFile(output, '', { flag: 'wx', mode: 0o600 })
  const rows: Result[] = []
  let executed = 0
  const emit = async (result: Result) => {
    rows.push(result)
    await writeFile(output, JSON.stringify(result) + '\n', { flag: 'a' })
    console.log(result.dsh, result.plugin, result.status, ...result.stages.filter(stage => stage.status === 'fail').map(stage => stage.stage + ': ' + stage.detail))
  }
  for (const version of versions) {
    const matching = []
    for (const target of targets) {
      if (!plan.get(target.project)!.includes(version)) continue
      if (matchesHost(version, target.range)) { matching.push(target); continue }
      const result = row(target, version)
      result.status = values['allow-outside-range'] ? 'not-applicable' : 'fail'
      if (result.status === 'fail') result.stages.push({ stage: 'range', status: 'fail', detail: 'DSH ' + version + ' is outside ' + target.range })
      await emit(result)
    }
    if (matching.length === 0) continue
    let runtime
    try { runtime = await ensureRuntime(root, version, { offline: values.offline }) }
    catch (error) {
      for (const target of matching) {
        const result = row(target, version)
        result.stages.push({ stage: 'prepare', status: 'fail', detail: diagnostic(error) })
        await emit(result)
      }
      continue
    }
    console.log(runtime.cache, runtime.version, runtime.entry)
    for (const target of matching) {
      executed++
      await emit(await runSmoke(root, runtime, target, values.offline ?? false))
    }
  }
  console.log('results:', output, '(executed ' + executed + ' of ' + rows.length + ')')
  return executed === 0 || rows.some(result => result.status === 'fail') ? 1 : 0
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { process.exitCode = await main(process.argv.slice(2)) }
  catch (error) { console.error(diagnostic(error)); process.exitCode = 1 }
}
