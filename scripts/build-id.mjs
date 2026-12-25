import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))

// Stamp the tool at build time, never the plugin repository running the CLI.
function revision() {
  if (!existsSync(join(root, '.git'))) return
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    const id = git('rev-parse', '--short=12', 'HEAD')
    return 'g' + id + (git('status', '--porcelain') ? '.dirty' : '')
  } catch { /* Source archives may be built without Git. */ }
}

let id = revision()
if (!id || id.endsWith('.dirty')) {
  const hash = createHash('sha256')
  for (const file of globSync(['package.json', 'bin/**/*.mjs', 'lib/**/*.js'], { cwd: root }).sort()) {
    hash.update(file.replaceAll('\\', '/')).update('\0').update(readFileSync(join(root, file))).update('\0')
  }
  id = (id ?? 'build') + '.' + hash.digest('hex').slice(0, 12)
}
writeFileSync(join(root, 'lib', 'build-id'), id + '\n')
