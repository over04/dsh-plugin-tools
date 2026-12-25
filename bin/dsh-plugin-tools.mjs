#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs'

const [command, ...args] = process.argv.slice(2)
if (command === '--version' || command === '-v') {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const build = new URL('../lib/build-id', import.meta.url)
  console.log(existsSync(build) ? version + '+' + readFileSync(build, 'utf8').trim() : version)
} else if (!command || command === '--help' || command === '-h') {
  console.log('dsh-plugin-tools <init plugin | init index | compat> [options]')
  console.log('dsh-plugin-tools compat --help')
} else {
  try {
    if (command === 'compat') process.exitCode = await (await import('../lib/compat.js')).main(args)
    else if (command === 'init') await (await import('../lib/init.js')).main(args)
    else throw Error('未知命令：' + command)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
