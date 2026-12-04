/** 调整版本号，是手动改动 X、Y、Z 的唯一入口。 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import semver from 'semver'
import { IDENTITY, LINE_MARKER, git, parseCatalog, type Entry } from './publish-dsh.ts'

const DIST = 'refs/heads/dist'
const TRACKING = 'refs/remotes/origin/dist'
const CATALOG = 'dsh-distributions.json'
const MANIFEST = 'package.json'
const LOCK = 'package-lock.json'

export type Part = 'major' | 'minor' | 'patch'
export const PARTS: readonly Part[] = ['major', 'minor', 'patch']

/** 上一次手动调整过的版本位，没有调整过时返回 null。 */
export function lastPart(published: string, current: string): Part | null {
  const base = semver.parse(published)
  const now = semver.parse(current)
  if (!base || !now) throw Error('Invalid version: ' + (base ? current : published))
  if (now.major > base.major) return 'major'
  if (now.minor > base.minor) return 'minor'
  if (now.patch > base.patch) return 'patch'
  return null
}

/** 允许调整的版本位，必须高于上一次前进的位；大版本之后先发版把修订号推进。 */
export function allowedParts(last: Part | null): Part[] {
  const order: Part[] = ['patch', 'minor', 'major']
  if (last === null) return order
  return order.slice(order.indexOf(last) + 1)
}

const versionAt = (cwd: string, rev: string): string =>
  (JSON.parse(git(cwd, ['show', rev + ':' + MANIFEST])) as { version: string }).version

const isAncestor = (cwd: string, older: string, newer: string): boolean => {
  try { git(cwd, ['merge-base', '--is-ancestor', older, newer]); return true } catch { return false }
}

/**
 * 上一次让版本号前进的是哪一位。
 * 手动调整之后没有发过正式版本，就是那次调整的位；否则是发版带来的修订号前进。
 */
export function previousPart(cwd: string, commit: string, entries: readonly Entry[]): Part {
  const hash = git(cwd, ['log', '-1', '--format=%H', '--grep', '^Bump the version to ', commit])
  if (hash === '') return 'patch'
  const released = entries.filter((entry) => entry.channel === 'stable').map((entry) => entry.source)
  if (released.some((source) => isAncestor(cwd, hash, source))) return 'patch'
  return lastPart(versionAt(cwd, hash + '^'), versionAt(cwd, hash)) ?? 'patch'
}

/** 按当前已发布的最高版本计算加一后的版本，未发布的位归零。 */
export function bumpVersion(base: string, part: Part): string {
  const parsed = semver.parse(base)
  if (!parsed) throw Error('Invalid version: ' + base)
  if (part === 'major') return parsed.major + 1 + '.0.0'
  if (part === 'minor') return parsed.major + '.' + (parsed.minor + 1) + '.0'
  if (part === 'patch') return parsed.major + '.' + parsed.minor + '.' + (parsed.patch + 1)
  throw Error('未知的版本位: ' + String(part))
}

const highest = (entries: readonly Entry[], fallback: string): string =>
  entries.map((entry) => entry.version).sort(semver.rcompare)[0] ?? fallback

/** 把 package.json 的版本改到加一后的值，并推送到 dev。 */
export function bump(options: {
  cwd?: string
  part?: string
  source?: string
  target?: string
  dryRun?: boolean
  log?: (message: string) => void
} = {}): string | null {
  const { cwd = process.cwd(), part = 'patch', source, target = 'refs/heads/dev', dryRun = false, log = console.log } = options
  if (!PARTS.includes(part as Part)) throw Error('版本位只能是 major、minor 或 patch，收到 ' + JSON.stringify(part))
  const commit = source ?? git(cwd, ['rev-parse', 'HEAD'])
  const manifest = JSON.parse(git(cwd, ['show', commit + ':' + MANIFEST])) as { name: string; version: string }
  const lock = JSON.parse(git(cwd, ['show', commit + ':' + LOCK])) as {
    version?: string; packages?: Record<string, { version?: string }>
  }
  if (!lock.packages?.['']) throw Error('缺少根锁文件信息: ' + commit)

  let dist = ''
  try {
    git(cwd, ['fetch', '--quiet', '--no-tags', 'origin', DIST + ':' + TRACKING])
    dist = git(cwd, ['rev-parse', TRACKING])
  } catch { dist = '' }
  const named = 'dsh-distributions.' + manifest.name + '.json'
  const catalog = dist !== '' && git(cwd, ['ls-tree', dist, '--', named]) !== '' ? named : CATALOG
  const entries = dist === '' ? [] : parseCatalog(git(cwd, ['show', dist + ':' + catalog]))
  const publishedBase = highest(entries, manifest.version)
  const previous = previousPart(cwd, commit, entries)
  const allowed = allowedParts(previous)
  if (!allowed.includes(part as Part)) {
    throw Error(allowed.length === 0
      ? '上次前进的是大版本，先发布一个正式版本把修订号推进，再调整版本位'
      : '上次前进的是 ' + previous + '，这次只能选 ' + allowed.join('、'))
  }
  const base = publishedBase
  const version = bumpVersion(base, part as Part)
  if (manifest.version === version) { log('已经是 ' + version + '，无需调整'); return null }
  if (!semver.gt(version, base)) throw Error('版本号只能前进，当前为 ' + base)
  if (dryRun) { log('将改为 ' + version + ' (dry run)'); return version }

  const tree = mkdtempSync(join(tmpdir(), 'dsh-bump-'))
  let next = ''
  try {
    const env = { GIT_INDEX_FILE: join(tree, 'index'), ...IDENTITY }
    git(cwd, ['read-tree', commit], { env })
    const manifestNext = { ...manifest, version }
    const lockNext = { ...lock, version, packages: { ...lock.packages, '': { ...lock.packages['']!, version } } }
    for (const [file, contents] of [[MANIFEST, manifestNext], [LOCK, lockNext]] as const) {
      const blob = git(cwd, ['hash-object', '-w', '--stdin'], { input: JSON.stringify(contents, null, 2) + '\n', env })
      git(cwd, ['update-index', '--cacheinfo', '100644,' + blob + ',' + file], { env })
    }
    next = git(cwd, ['commit-tree', git(cwd, ['write-tree'], { env }), '-p', commit], {
      env, input: 'Bump the version to ' + version + '\n\n' + LINE_MARKER + version.split('.').slice(0, 2).join('.') + '\n',
    })
  } finally { rmSync(tree, { recursive: true, force: true }) }
  git(cwd, ['push', '--quiet', 'origin', next + ':' + target])
  log(version + ': ' + next + ' <- ' + commit)
  return version
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const argv = process.argv.slice(2)
  const option = (name: string): string | undefined => {
    const index = argv.indexOf('--' + name)
    return index < 0 ? undefined : argv[index + 1]
  }
  bump({ part: option('part') ?? 'patch', source: option('source'), dryRun: argv.includes('--dry-run') })
}