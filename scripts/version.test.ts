import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test('version identifies the packaged CLI, not the invoking repository', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-tools-version-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const name of ['scripts', 'bin', 'lib']) await mkdir(join(dir, name))
  for (const file of ['scripts/build-id.mjs', 'bin/dsh-plugin-tools.mjs']) {
    await copyFile(new URL('../' + file, import.meta.url), join(dir, file))
  }
  await writeFile(join(dir, 'package.json'), JSON.stringify({ version: '1.2.3' }))
  const cli = join(dir, 'bin/dsh-plugin-tools.mjs')
  const stamp = () => execFileSync(process.execPath, [join(dir, 'scripts/build-id.mjs')])
  const version = (arg: string) => execFileSync(process.execPath, [cli, arg], { encoding: 'utf8' }).trim()

  await writeFile(join(dir, 'lib/main.js'), 'export const value = 1')
  stamp()
  const first = version('--version')
  assert.match(first, /^1\.2\.3\+build\.[a-f0-9]{12}$/)
  stamp()
  assert.equal(version('-v'), first)
  await writeFile(join(dir, 'lib/main.js'), 'export const value = 2')
  stamp()
  assert.notEqual(version('--version'), first)
})
