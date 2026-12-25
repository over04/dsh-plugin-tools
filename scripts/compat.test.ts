import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { cacheRoot, ensureRuntime, fixtureEnv, matchesHost, toolchain, withFixture } from './compat-runtime.ts'
import { pnpmFlags, redact } from './compat-smoke.ts'
import { versionsOf } from './compat.ts'
import { supportRange } from './project-versions.ts'

const version = '0.2.2-rc.5'
const cli = fileURLToPath(new URL('./compat.ts', import.meta.url))

async function scratch(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'compat-test-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  return root
}

async function mockStock(reported: string, staging: string, declare = reported): Promise<void> {
  const pkg = join(staging, 'node_modules', '@deepseek-ai', 'dsh')
  await mkdir(pkg, { recursive: true })
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: declare, bin: { dsh: 'cli.cjs' } }))
  await writeFile(join(pkg, 'cli.cjs'), 'console.log(' + JSON.stringify(reported) + ')\n')
}

async function plugin(root: string): Promise<string> {
  const dir = join(root, 'fixture')
  await mkdir(dir)
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'dsh-fixture', version: '0.0.1', main: './lib.js',
    engines: { dsh: version }, dsh: { bundle: { patch: './patch.yml' } } }))
  await writeFile(join(dir, 'lib.js'), 'export const name = "dsh-fixture"\n')
  await writeFile(join(dir, 'patch.yml'), '[]\n')
  return dir
}

test('pnpm add and remove use supported script and offline flags', () => {
  assert.deepEqual(pnpmFlags('add', false), ['--ignore-scripts'])
  assert.deepEqual(pnpmFlags('add', true), ['--ignore-scripts', '--offline'])
  assert.deepEqual(pnpmFlags('remove', false), ['--config.ignore-scripts=true'])
  assert.deepEqual(pnpmFlags('remove', true), ['--config.ignore-scripts=true', '--config.offline=true'])
})

test('plugin declarations cover prereleases between endpoints without gaps', () => {
  const declared = (dsh: string) => supportRange({ engines: { dsh } })
  const range = declared('>=0.2.2-rc.5 <=0.3.0-rc.4')
  for (const v of [version, '0.2.3-alpha.3', '0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0-rc.3', '0.3.0-rc.4']) {
    assert.equal(matchesHost(v, range), true, v)
  }
  for (const v of ['0.2.2-rc.4', '0.3.0-rc.5', '0.3.0']) assert.equal(matchesHost(v, range), false, v)
  assert.equal(declared(version), version)
  assert.throws(() => declared('>=0.2.2-rc.5 <0.3.0-0 || 0.3.0-rc.4'), /连续区间/)
  assert.throws(() => declared('0.2.2-rc.5 || 0.3.0-rc.4'), /连续区间/)
  assert.throws(() => declared('>=0.3.0-rc.4 <0.2.2-rc.5'), /连续区间/)
})

test('uses one absolute local cache and the DSH prerelease SemVer rules', () => {
  const home = join(tmpdir(), 'home'), root = join(home, 'shared')
  assert.equal(cacheRoot({ DSH_COMPAT_ROOT: root }, home, 'linux'), root)
  assert.equal(cacheRoot({ XDG_CACHE_HOME: 'relative' }, home, 'linux'), join(home, '.dsh-plugin-tools'))
  assert.throws(() => cacheRoot({ DSH_COMPAT_ROOT: 'relative' }, home, 'linux'), /must be absolute/)
  assert.equal(matchesHost('0.2.3-alpha.3', '>=0.2.2-rc.5 <0.3.0-0'), true)
  assert.equal(matchesHost('0.2.3-alpha.3', version + ' || 0.2.3-alpha.3'), true)
  assert.equal(matchesHost('0.2.3-alpha.2', version + ' || 0.2.3-alpha.3'), false)
  assert.deepEqual(versionsOf(version + ', ' + version), [version])
  assert.throws(() => versionsOf(''), /At least one/)
  assert.throws(() => versionsOf('latest'), /exact DSH version/)
})

test('concurrent runs prepare the same host without corrupting it', async (t) => {
  const root = await scratch(t)
  const install = (version: string, staging: string) => mockStock(version, staging)
  const initial = await Promise.all([ensureRuntime(root, version, { install }), ensureRuntime(root, version, { install })])
  assert.equal(initial[0].entry, initial[1].entry)
  assert.ok(initial.every(r => r.cache === 'HIT' || r.cache === 'MISS'))
  assert.equal((await ensureRuntime(root, version, { offline: true })).entry, initial[0].entry)
  await assert.rejects(ensureRuntime(root, '0.2.3-alpha.3', { offline: true, install }), /Offline cache miss/)
  const dir = join(root, 'runtimes', 'cli', toolchain)
  assert.deepEqual((await readdir(dir)).filter(name => name.startsWith('.setup-') || name.startsWith('.stale-')), [])
})

test('a failed setup publishes no ready host and can be retried', async (t) => {
  const root = await scratch(t)
  await assert.rejects(ensureRuntime(root, version, { install: (expected, staging) => mockStock('wrong', staging, expected) }), /executable reported wrong/)
  await assert.rejects(ensureRuntime(root, version, { offline: true }), /Offline cache miss/)
  const good = await ensureRuntime(root, version, { install: (expected, staging) => mockStock(expected, staging) })
  assert.equal(good.cache, 'MISS')
})

test('concurrent runs use separate temporary profiles and clean up', async (t) => {
  const root = await scratch(t), observed: string[] = []
  let running = 0
  let ready!: () => void
  const both = new Promise<void>((resolve, reject) => {
    ready = resolve
    AbortSignal.timeout(2000).addEventListener('abort', () => reject(new Error('Concurrent run did not start')), { once: true })
  })
  const work = (tag: string) => withFixture(root, async (dir) => {
    if (++running === 2) ready()
    await both
    assert.deepEqual(await readdir(dir), [])
    const env = fixtureEnv(root, dir, true)
    assert.equal(env.npm_config_offline, 'true')
    observed.push(env.DSH_HOME!)
    assert.equal(env.HOME, dir)
    assert.equal(env.DEEPSEEK_API_KEY, undefined)
    await writeFile(join(dir, 'previous-run.txt'), tag)
    running--
  })
  await Promise.all([work('one'), work('two')])
  assert.equal(new Set(observed).size, 2)
  assert.deepEqual(await readdir(join(root, 'runs')), [])
  assert.equal(redact('url?token=secret\nSet-Cookie: secret'), 'url?token=[redacted]\nSet-Cookie: [redacted]')
})

test('zero matching rows and an offline setup miss both fail visibly without overwriting results', async (t) => {
  const root = await scratch(t), dir = await plugin(root)
  const run = (v: string, output: string, ...extra: string[]) => spawnSync(process.execPath,
    [cli, 'run', '--versions', v, '--offline', '--plugin', dir, '--out', output, ...extra],
    { env: { ...process.env, INIT_CWD: root, DSH_COMPAT_ROOT: root }, encoding: 'utf8' })
  const noMatch = join(root, 'skip.jsonl'), miss = join(root, 'miss.jsonl')
  assert.equal(run('0.2.3-alpha.2', noMatch, '--allow-outside-range').status, 1)
  assert.equal(JSON.parse(await readFile(noMatch, 'utf8')).status, 'not-applicable')
  assert.equal(run(version, miss).status, 1)
  const saved = await readFile(miss, 'utf8')
  assert.match(JSON.parse(saved).stages[0].detail, /Offline cache miss/)
  assert.equal(run(version, miss).status, 1)
  assert.equal(await readFile(miss, 'utf8'), saved)
  await assert.rejects(access(join(root, 'runs')))
})
