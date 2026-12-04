#!/usr/bin/env node
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import semver from 'semver'
import { record } from './compat-runtime.ts'
import { supportBadge } from './project-versions.ts'

const toolRoot = fileURLToPath(new URL('..', import.meta.url))
const templateDir = 'templates/plugin'
const templateRoot = join(toolRoot, templateDir)
const templateName = 'dsh-plugin-template'
const text = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
const put = async (out: string, path: string, content: string) => {
  const file = join(out, path)
  await mkdir(resolve(file, '..'), { recursive: true })
  await writeFile(file, content, 'utf8')
}
const load = async (dir: string, path: string) => readFile(join(dir, path), 'utf8')
const loadObject = async (dir: string, path: string) => record(JSON.parse(await load(dir, path)))

const githubOwner = /^[a-z\d][a-z\d-]{0,38}$/i
function repositoryName(value: unknown): string {
  if (typeof value !== 'string') throw Error('Expected GitHub repository as OWNER/REPO')
  const [owner, repo, ...rest] = value.split('/')
  if (!githubOwner.test(owner) || !repo || !/^[a-z\d_.-]{1,100}$/i.test(repo) || /^\.+$|\.git$/i.test(repo) || rest.length) {
    throw Error('Invalid GitHub repository: ' + value)
  }
  return value
}

async function copyTemplate(out: string) {
  await mkdir(out, { recursive: true })
  for (const dir of ['src', 'scripts', 'tests', 'docs', '.github', '.agents']) {
    await cp(join(templateRoot, dir), join(out, dir), { recursive: true })
  }
  for (const file of ['LICENSE', 'tsconfig.json', 'AGENTS.md', 'README.md', 'cordis.patch.yml', 'package.json']) {
    await put(out, file, await load(templateRoot, file))
  }
  await put(out, '.gitignore', await load(templateRoot, 'gitignore.template'))
}

function lockIdentity(lock: Record<string, unknown>, next: { name: string; version?: string; engines?: {dsh: string} }) {
  const packages = record(lock.packages)
  if (!Object.hasOwn(packages, '')) throw Error('Missing root npm lockfile package')
  const root = { ...record(packages['']), ...next }
  return { ...lock, name: next.name, ...(next.version === undefined ? {} : { version: next.version }), packages: { ...packages, '': root } }
}

export async function createIndex(out: string, indexRoot: string, repository: string, en: string, zh: string, owners: string[]) {
  repositoryName(repository)
  if (!en.trim() || !zh.trim() || !owners.length || owners.some(owner => !githubOwner.test(owner))) {
    throw Error('Provide nonempty index titles and valid GitHub owners')
  }
  const current = repositoryName((await loadObject(indexRoot, 'index.config.json')).repository)
  const config = { repository, title: { en: en.trim(), zh: zh.trim() }, allowedOwners: [...new Set(owners.map(owner => owner.toLowerCase()))] }
  await mkdir(out)
  for (const dir of ['scripts', 'docs', '.github']) await cp(join(indexRoot, dir), join(out, dir), { recursive: true })
  for (const file of ['.gitignore', 'tsconfig.json']) await put(out, file, await load(indexRoot, file))
  const packageName = repository.toLowerCase().replace('/', '-')
  const manifest = await loadObject(indexRoot, 'package.json')
  await put(out, 'package.json', text({ ...manifest, name: packageName }))
  await put(out, 'package-lock.json', text(lockIdentity(await loadObject(indexRoot, 'package-lock.json'), { name: packageName })))
  await put(out, 'index.config.json', text(config))
  await put(out, 'sources.json', '[]\n')
  await put(out, 'dsh-index.json', text({ format: 1, title: config.title, plugins: [] }))
  await put(out, 'dsh-index-dev.json', text({ format: 1, title: { en: config.title.en + ' (dev)', zh: config.title.zh + '（开发版）' }, plugins: [] }))
  const workflow = '.github/workflows/publish.yml'
  await put(out, workflow, (await load(indexRoot, workflow)).replaceAll(current, repository))
  const base = 'https://raw.githubusercontent.com/' + repository + '/main/'
  await put(out, 'README.md', '# ' + config.title.zh + '\n\n在 DSH「插件 → 发现 → 管理索引源」添加：\n\n' +
    '- 主索引：' + base + 'dsh-index.json\n- 开发索引：' + base + 'dsh-index-dev.json\n\n' +
    '插件源登记在 [sources.json](sources.json)。维护见[自建索引](docs/self-host.md)和[开发规范](https://github.com/over04/dsh-plugin-tools/blob/main/docs/plugin-development.md)。\n')
}

export async function createPlugin(out: string, name: string, repository: string, index: string, dsh: string) {
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(name) || name === templateName) throw Error('Use a new, lowercase plugin package name')
  repositoryName(repository)
  repositoryName(index)
  if (!dsh.trim() || !semver.validRange(dsh)) throw Error('Provide a valid --dsh version range')
  const manifest = await loadObject(templateRoot, 'package.json')
  const lock = await loadObject(templateRoot, 'npm-lock.template.json')
  if (manifest.name !== templateName) throw Error('Unexpected built-in plugin template identity')
  await mkdir(out)
  await copyTemplate(out)
  const rewrite = (value: string) => value.replace(/over04\/plugin-index|dsh-plugin-template/g,
    (found) => found === templateName ? name : index)
  for (const file of ['cordis.patch.yml', 'src/index.ts', 'src/client/index.ts', 'tests/plugin.test.mjs', '.agents/development.md']) {
    await put(out, file, rewrite(await load(templateRoot, file)))
  }
  for (const wf of ['pr', 'dev-build', 'release', 'bump']) {
    const file = '.github/workflows/' + wf + '.yml'
    const source = rewrite(await load(templateRoot, file)).replace('    secrets: inherit', '    secrets:\n      DSH_INDEX_SYNC_TOKEN: ' + '$' + '{{ secrets.DSH_INDEX_SYNC_TOKEN }}')
    await put(out, file, source)
  }
  const next = { name, version: '0.0.1', engines: { dsh } }
  await put(out, 'package.json', text({ ...manifest, ...next, description: name, repository: { type: 'git', url: 'git+https://github.com/' + repository + '.git' } }))
  await put(out, 'package-lock.json', text(lockIdentity(lock, next)))
  await put(out, 'README.md', '# ' + name + '\n\n通过 [DSH 插件索引](https://github.com/' + index + ')安装发布版本。\n\n' +
    supportBadge(dsh) + '\n')
  await put(out, 'AGENTS.md', rewrite(await load(templateRoot, 'AGENTS.md')))
}

export async function main(argv: string[]) {
  const [command, ...args] = argv
  const { values } = parseArgs({ args, options: {
    out: { type: 'string' }, repository: { type: 'string' }, 'title-en': { type: 'string' }, 'title-zh': { type: 'string' },
    from: { type: 'string' }, owner: { type: 'string', multiple: true }, name: { type: 'string' }, index: { type: 'string' }, dsh: { type: 'string' },
  } })
  const cwd = process.env.INIT_CWD ?? process.cwd()
  if (!values.out || !values.repository) throw Error('Required: --out NEW_DIRECTORY --repository OWNER/REPO')
  const out = resolve(cwd, values.out)
  if (command === 'index') {
    const repo = repositoryName(values.repository)
    const source = resolve(cwd, values.from ?? '.')
    await createIndex(out, source, repo, values['title-en'] ?? repo, values['title-zh'] ?? repo, values.owner ?? [repo.split('/')[0]])
  } else if (command === 'plugin') {
    if (!values.name || !values.index || !values.dsh) throw Error('Required: --name PACKAGE --index OWNER/REPO --dsh RANGE')
    await createPlugin(out, values.name, values.repository, values.index, values.dsh)
  } else throw Error('Expected init index or init plugin')
  console.log('Created', out)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { await main(process.argv.slice(2)) }
  catch (error) { console.error((error as Error).message); process.exitCode = 1 }
}
