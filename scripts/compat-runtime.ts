import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import semver from 'semver'

const exec = promisify(execFile)
const PACKAGE = '@deepseek-ai/dsh'
export const toolchain = process.platform + '-' + process.arch + '-node' + process.versions.node
const text = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

export function cacheRoot(env = process.env, home = homedir(), platform = process.platform): string {
  if (env.DSH_COMPAT_ROOT) {
    if (!isAbsolute(env.DSH_COMPAT_ROOT)) throw Error('DSH_COMPAT_ROOT must be absolute')
    return resolve(env.DSH_COMPAT_ROOT)
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA && isAbsolute(env.LOCALAPPDATA) ? env.LOCALAPPDATA : join(home, 'AppData', 'Local')
    return join(local, 'DSHPluginTools')
  }
  return join(home, '.dsh-plugin-tools')
}

export function exactVersion(value: string): string {
  if (semver.valid(value) !== value || value.includes('+')) throw Error('Expected an exact DSH version: ' + value)
  return value
}

export function matchesHost(version: string, range: string): boolean {
  if (!range.trim() || !semver.validRange(range)) throw Error('Invalid engines.dsh range: ' + range)
  return semver.satisfies(version, range, { includePrerelease: true })
}

export function pnpmStore(root: string): string {
  const override = process.env.DSH_COMPAT_PNPM_STORE
  if (override && !isAbsolute(override)) throw Error('DSH_COMPAT_PNPM_STORE must be absolute')
  if (override) return override
  const home = homedir()
  const existing = process.platform === 'win32' ? join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'pnpm', 'store')
    : process.platform === 'darwin' ? join(home, 'Library', 'pnpm', 'store')
    : join(process.env.XDG_DATA_HOME || join(home, '.local', 'share'), 'pnpm', 'store')
  return existsSync(existing) ? existing : join(root, 'store', 'pnpm')
}

export function corepackHome(root: string): string {
  const configured = process.env.DSH_COMPAT_COREPACK_HOME ?? process.env.COREPACK_HOME
  if (configured) {
    if (!isAbsolute(configured)) throw Error('Corepack cache path must be absolute')
    return configured
  }
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    : process.env.XDG_CACHE_HOME || join(homedir(), '.cache')
  const installed = join(base, 'node', 'corepack')
  return existsSync(installed) ? installed : join(root, 'store', 'corepack')
}

export function browserCache(env = process.env): string {
  if (env.PLAYWRIGHT_BROWSERS_PATH && isAbsolute(env.PLAYWRIGHT_BROWSERS_PATH)) return env.PLAYWRIGHT_BROWSERS_PATH
  const home = homedir()
  const base = process.platform === 'win32' ? env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    : process.platform === 'darwin' ? join(home, 'Library', 'Caches')
    : env.XDG_CACHE_HOME && isAbsolute(env.XDG_CACHE_HOME) ? env.XDG_CACHE_HOME : join(home, '.cache')
  return join(base, 'ms-playwright')
}

export function fixtureEnv(root: string, fixture: string, offline: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  const allowed = /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|LANG|LC_[A-Z_]+|TZ|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i
  for (const [key, value] of Object.entries(process.env)) {
    if (allowed.test(key)) env[key] = value
  }
  return {
    ...env, CI: '1', HOME: fixture, USERPROFILE: fixture,
    DSH_HOME: join(fixture, 'dsh'), PNPM_HOME: join(fixture, 'pnpm'),
    APPDATA: join(fixture, 'appdata'), LOCALAPPDATA: join(fixture, 'localappdata'),
    XDG_CONFIG_HOME: join(fixture, 'config'), XDG_DATA_HOME: join(fixture, 'data'),
    XDG_CACHE_HOME: join(fixture, 'cache'), XDG_STATE_HOME: join(fixture, 'state'),
    TEMP: fixture, TMP: fixture, TMPDIR: fixture,
    npm_config_cache: join(root, 'store', 'npm'), npm_config_userconfig: join(fixture, '.npmrc'),
    npm_config_offline: offline ? 'true' : 'false', npm_config_fetch_retries: '1',
    npm_config_manage_package_manager_versions: 'false', npm_config_store_dir: pnpmStore(root),
    PLAYWRIGHT_BROWSERS_PATH: browserCache(),
    COREPACK_HOME: corepackHome(root), COREPACK_DEFAULT_TO_LATEST: '0', COREPACK_ENABLE_AUTO_PIN: '0',
    ...(offline ? { COREPACK_ENABLE_NETWORK: '0' } : {}),
    GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
  }
}

export async function withLock<T>(file: string, work: () => Promise<T>, timeout = 900_000): Promise<T> {
  await mkdir(dirname(file), { recursive: true })
  const until = Date.now() + timeout
  let lease
  while (!lease) {
    try { lease = await open(file, 'wx', 0o600) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (Date.now() >= until) throw Error('Timed out waiting for ' + file + '; check the recorded owner before clearing a stale lock')
      await delay(120)
    }
  }
  try {
    await lease.writeFile(text({ pid: process.pid, startedAt: new Date().toISOString() }))
    return await work()
  } finally {
    await lease.close()
    await rm(file)
  }
}

export async function useSlot<T>(root: string, work: (fixture: string) => Promise<T>): Promise<T> {
  return withLock(join(root, 'locks', 'slot-1.lock'), async () => {
    const runs = join(root, 'runs')
    await mkdir(runs, { recursive: true })
    const fixture = await mkdtemp(join(runs, 'slot-1-'))
    try { return await work(fixture) }
    finally { await rm(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
  })
}

function installedDir(root: string, version: string): string {
  return join(root, 'runtimes', 'cli', toolchain, exactVersion(version))
}

interface Ready {
  format: 1
  version: string
  toolchain: string
  kind: 'managed' | 'external'
  entry: string
}

export interface Runtime {
  version: string
  entry: string
  packageDir: string
  cache: 'HIT' | 'MISS' | 'ADOPTED'
}

export async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, 'utf8'))
}

export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export async function packageEntry(packagePath: string, version: string): Promise<string> {
  const pkg = record(await readJson(packagePath))
  if (pkg.name !== PACKAGE || pkg.version !== version) throw Error('Expected ' + PACKAGE + '@' + version + ' in ' + packagePath)
  const bin = typeof pkg.bin === 'string' ? pkg.bin : record(pkg.bin).dsh
  if (typeof bin !== 'string' || !bin || isAbsolute(bin)) throw Error('Invalid DSH CLI entry in ' + packagePath)
  const dir = await realpath(dirname(packagePath))
  const entry = await realpath(resolve(dir, bin))
  const rel = relative(dir, entry)
  if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
    throw Error('DSH CLI entry must be inside ' + dir)
  }
  if (!(await stat(entry)).isFile()) throw Error('Invalid DSH CLI entry: ' + entry)
  return entry
}

async function actualVersion(entry: string, root: string, cwd: string): Promise<string> {
  const check = join(root, 'version-probe')
  await mkdir(check, { recursive: true })
  const { stdout } = await exec(process.execPath, [entry, '--version'], {
    cwd, env: fixtureEnv(root, check, true), timeout: 20_000,
  })
  return stdout.trim()
}

async function readyRuntime(root: string, version: string): Promise<Runtime | undefined> {
  const dir = installedDir(root, version)
  try {
    const ready = record(await readJson(join(dir, 'ready.json')))
    if (ready.format !== 1 || ready.version !== version || ready.toolchain !== toolchain || typeof ready.entry !== 'string') return
    if (ready.kind !== 'managed' && ready.kind !== 'external') return
    const packagePath = ready.kind === 'managed' ? join(dir, 'node_modules', PACKAGE, 'package.json') : ready.entry
    const entry = await packageEntry(packagePath, version)
    if (await actualVersion(entry, root, dir) !== version) return
    return { version, entry, packageDir: await realpath(dirname(packagePath)), cache: 'HIT' }
  } catch { return }
}

async function npmEntry(): Promise<string> {
  const binDir = dirname(process.execPath)
  const paths = (process.env.PATH ?? process.env.Path ?? '').split(delimiter).filter(Boolean)
  const candidates = [process.env.npm_execpath, join(binDir, 'node_modules/npm/bin/npm-cli.js'),
    join(binDir, '../lib/node_modules/npm/bin/npm-cli.js'), ...paths.flatMap((path) => [
      join(path, 'npm'), join(path, 'node_modules/npm/bin/npm-cli.js'),
    ])]
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      const real = await realpath(candidate)
      if (basename(real) === 'npm-cli.js' && (await stat(real)).isFile()) return real
    } catch { /* Check the next location. */ }
  }
  throw Error('Cannot locate npm-cli.js. Install Node.js with npm and retry dsh-plugin-tools compat.')
}

export async function installStock(version: string, staging: string, root: string): Promise<void> {
  const home = join(staging, '.installer-home')
  await mkdir(home, { recursive: true })
  await writeFile(join(staging, 'package.json'), text({ name: 'dsh-compat-stock-host', private: true }))
  const npm = await npmEntry()
  await exec(process.execPath, [npm, 'install', '--ignore-scripts', '--prefer-offline', '--no-audit', '--no-fund',
    '--save-exact', '--registry=https://registry.npmjs.org', PACKAGE + '@' + version], {
    cwd: staging, env: fixtureEnv(root, home, false), timeout: 600_000, maxBuffer: 4 * 1024 * 1024,
  })
  await rm(home, { recursive: true, force: true, maxRetries: 5 })
}

export async function ensureRuntime(root: string, version: string, options: {
  offline?: boolean
  adoptPackage?: string
  install?: typeof installStock
} = {}): Promise<Runtime> {
  const dest = installedDir(root, version)
  const read = () => readyRuntime(root, version)
  if (!options.adoptPackage) {
    const runtime = await read()
    if (runtime) return runtime
  }
  return withLock(join(root, 'locks', 'cli-' + toolchain + '-' + version + '.lock'), async () => {
    const old = await read()
    if (old) {
      if (options.adoptPackage && old.entry !== await packageEntry(options.adoptPackage, version)) {
        throw Error('This version already has a valid registration: ' + old.entry)
      }
      return old
    }
    if (options.offline && !options.adoptPackage) throw Error('Offline cache miss: DSH ' + version + ' (' + toolchain + ')')
    await mkdir(dirname(dest), { recursive: true })
    const staging = await mkdtemp(join(dirname(dest), '.setup-'))
    try {
      const adopted = options.adoptPackage ? await realpath(options.adoptPackage) : undefined
      if (!adopted) await (options.install ?? installStock)(version, staging, root)
      const pkg = adopted ?? join(staging, 'node_modules', PACKAGE, 'package.json')
      const entry = await packageEntry(pkg, version)
      const found = await actualVersion(entry, root, staging)
      if (found !== version) throw Error('Expected DSH ' + version + ', executable reported ' + found)
      const ready: Ready = { format: 1, version, toolchain, kind: adopted ? 'external' : 'managed', entry: adopted ?? 'node_modules/@deepseek-ai/dsh/package.json' }
      await writeFile(join(staging, 'ready.json'), text(ready))
      try {
        // Rename a broken cache out of the lookup path before publishing the complete replacement.
        await rename(dest, join(staging, '.old-install'))
        await rm(join(staging, '.old-install'), { recursive: true, force: true, maxRetries: 5 })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      await rename(staging, dest)
      const runtime = await read()
      if (!runtime) throw Error('DSH failed verification after entering the cache: ' + dest)
      return { ...runtime, cache: adopted ? 'ADOPTED' : 'MISS' }
    } finally { await rm(staging, { recursive: true, force: true, maxRetries: 5 }) }
  })
}
