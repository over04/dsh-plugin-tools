#!/usr/bin/env node
import { readFileSync } from 'node:fs'

const [command, ...args] = process.argv.slice(2)
if (command === '--version' || command === '-v') {
  console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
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
