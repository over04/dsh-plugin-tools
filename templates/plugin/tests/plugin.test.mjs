import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, name } from '../lib/index.js'

test('宿主入口导出名称与 apply', () => {
  assert.equal(name, 'dsh-plugin-template')
  assert.equal(typeof apply, 'function')
})
