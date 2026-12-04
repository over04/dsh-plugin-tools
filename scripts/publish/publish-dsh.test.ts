import assert from 'node:assert/strict'
import { test } from 'node:test'
import { channelOf, nextVersion, parseCatalog, type Channel, type Entry } from './publish-dsh.ts'

const row = (version: string, channel: Channel = channelOf(version)): Entry =>
  ({ version, channel, source: 'a'.repeat(40), commit: 'b'.repeat(40) })

test('dev builds advance the build counter and keep the patch', () => {
  assert.equal(nextVersion('0.1.0', [], 'dev'), '0.1.0-dev.1')
  assert.equal(nextVersion('0.1.0', [row('0.1.0-dev.1')], 'dev'), '0.1.0-dev.2')
  assert.equal(nextVersion('0.1.0', [row('0.1.0-dev.1'), row('0.1.0-dev.2')], 'dev'), '0.1.0-dev.3')
})

test('a release keeps the patch of the dev builds it promotes', () => {
  const entries = [row('0.1.0-dev.1'), row('0.1.0-dev.2')]
  assert.equal(nextVersion('0.1.0', entries, 'alpha'), '0.1.0-alpha.1')
  assert.equal(nextVersion('0.1.0', [...entries, row('0.1.0-alpha.1')], 'rc'), '0.1.0-rc.1')
  assert.equal(nextVersion('0.1.0', [...entries, row('0.1.0-alpha.1'), row('0.1.0-rc.1')], 'stable'), '0.1.0')
  assert.equal(nextVersion('0.1.0', [...entries, row('0.1.0-alpha.1'), row('0.1.0-alpha.2')], 'alpha'), '0.1.0-alpha.3')
})

test('the next dev build advances the patch after a release', () => {
  const entries = [row('0.1.0-dev.1'), row('0.1.0')]
  assert.equal(nextVersion('0.1.0', entries, 'dev'), '0.1.1-dev.1')
  assert.equal(nextVersion('0.1.0', [...entries, row('0.1.1-dev.1')], 'dev'), '0.1.1-dev.2')
  assert.equal(nextVersion('0.1.0', [...entries, row('0.1.1-dev.1')], 'stable'), '0.1.1')
})

test('a release needs the dev build it promotes', () => {
  assert.throws(() => nextVersion('0.1.0', [row('0.1.0-dev.1'), row('0.1.0')], 'stable'), /No dev build/)
  assert.throws(() => nextVersion('0.1.0', [], 'alpha'), /No dev build/)
})

test('a tagged baseline still numbers from its X.Y.Z', () => {
  assert.equal(nextVersion('0.2.0-win-linux', [row('0.2.1-dev.1'), row('0.2.1')], 'dev'), '0.2.2-dev.1')
  assert.equal(nextVersion('0.2.0-win-linux', [row('0.2.1-dev.1')], 'stable'), '0.2.1')
})

test('a hand-maintained X.Y starts its own line', () => {
  assert.equal(nextVersion('0.2.0', [row('0.1.7-dev.3'), row('0.1.7')], 'dev'), '0.2.0-dev.1')
})

test('existing patch-level dev builds continue their line', () => {
  assert.equal(nextVersion('0.1.0', [row('0.1.1-dev.14')], 'dev'), '0.1.1-dev.15')
})

test('catalogs without a recorded channel derive it from the version', () => {
  assert.equal(channelOf('1.2.3'), 'stable')
  assert.equal(channelOf('1.2.3-dev.4'), 'dev')
  assert.equal(channelOf('1.2.3-rc.2'), 'rc')
  assert.throws(() => channelOf('1.2.3-beta.1'), /Unknown distribution channel/)
})

test('catalogs reject duplicates and malformed rows', () => {
  const catalog = (releases: unknown): string => JSON.stringify({ format: 1, releases })
  const ok = { version: '0.1.0', source: 'a'.repeat(40), commit: 'b'.repeat(40) }
  assert.equal(parseCatalog(catalog([ok]))[0]!.channel, 'stable')
  assert.throws(() => parseCatalog(catalog([ok, { ...ok, commit: 'c'.repeat(40) }])), /duplicate/)
  assert.throws(() => parseCatalog(catalog([{ ...ok, source: 'short' }])), /Invalid/)
  assert.throws(() => parseCatalog('{"format":2,"releases":[]}'), /Invalid distribution catalog/)
})
