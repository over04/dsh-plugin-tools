/** The DSH plugin distribution protocol, implemented once for every plugin repository. */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import semver from 'semver'
import { supportRange } from '../project-versions.ts'

const DIST = 'refs/heads/dist'
const TRACKING = 'refs/remotes/origin/dist'
const CATALOG = 'dsh-distributions.json'
const MANIFEST = 'package.json'
const LOCK = 'package-lock.json'
const OID = /^[a-f0-9]{40}$/

export type Channel = 'dev' | 'alpha' | 'rc' | 'stable'
export const CHANNELS: readonly Channel[] = ['dev', 'alpha', 'rc', 'stable']

/** One published version, as recorded in the distribution catalog. */
export interface Entry {
  readonly version: string
  readonly source: string
  readonly commit: string
  readonly channel: Channel
  readonly publishedAt?: number
}

export const IDENTITY = {
  GIT_AUTHOR_NAME: 'github-actions[bot]',
  GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
  GIT_COMMITTER_NAME: 'github-actions[bot]',
  GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
}

/** Run Git in one repository; every failure names the command that failed. */
export function git(cwd: string, args: readonly string[], options: { env?: Record<string, string>; input?: string } = {}): string {
  try {
    return execFileSync('git', args, {
      cwd, input: options.input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...options.env },
    }).trimEnd()
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString().trim()
    throw Error('git ' + String(args[0]) + ' failed: ' + (stderr || (error as Error).message))
  }
}

/** Channel of a version, including catalogs written before channels were recorded. */
export function channelOf(version: string): Channel {
  const [tag] = semver.prerelease(version) ?? []
  if (tag === 'dev' || tag === 'alpha' || tag === 'rc') return tag
  if (tag === undefined) return 'stable'
  throw Error('Unknown distribution channel: ' + version)
}

/** Parse a distribution catalog. */
export function parseCatalog(content: string): Entry[] {
  const data = JSON.parse(content) as { format?: number; releases?: readonly Partial<Entry>[] }
  if (data.format !== 1 || !Array.isArray(data.releases)) throw Error('Invalid distribution catalog')
  const seen = new Set<string>()
  return data.releases.map((row) => {
    const { version, source, commit, publishedAt } = row
    if (typeof version !== 'string' || typeof source !== 'string' || typeof commit !== 'string' ||
      !OID.test(commit) || !OID.test(source) || semver.valid(version) !== version || version.includes('+') ||
      seen.has(version)) throw Error('Invalid or duplicate distribution version: ' + String(version))
    seen.add(version)
    return { version, source, commit, channel: channelOf(version), ...(publishedAt === undefined ? {} : { publishedAt }) }
  })
}

const patchOf = (version: string): number => semver.parse(version)?.patch ?? -1

/** 版本线，取主次版本号。 */
export const lineOf = (version: string): string => {
  const parsed = semver.parse(version)
  if (!parsed) throw Error('Invalid version: ' + version)
  return parsed.major + '.' + parsed.minor
}

/** 已发布版本中的最高版本线。 */
export function publishedLine(entries: readonly Entry[]): string {
  let best = ''
  for (const entry of entries) {
    const candidate = lineOf(entry.version)
    if (best === '' || semver.gt(candidate + '.0', best + '.0')) best = candidate
  }
  return best
}

export const LINE_MARKER = 'Release-Line: '

/**
 * Pick the next version for one channel.
 * A dev build keeps the patch of the line it belongs to and only advances its build counter; a
 * release uses that same patch, and the next dev build then advances the patch. X.Y comes from the
 * package baseline and is maintained by hand.
 */
export function nextVersion(baseline: string, entries: readonly Entry[], channel: Channel): string {
  if (!CHANNELS.includes(channel)) throw Error('Unknown channel: ' + channel)
  // A baseline may carry its own tag (0.2.0-win-linux); only its X.Y.Z takes part in numbering.
  const base = semver.parse(baseline)
  if (!base) throw Error('Invalid package baseline: ' + baseline)
  const line = entries.filter((entry) => {
    const parsed = semver.parse(entry.version)
    return parsed !== null && parsed.major === base.major && parsed.minor === base.minor
  })
  const released = line.filter((entry) => entry.channel === 'stable').map((entry) => patchOf(entry.version))
  const highestPatch = Math.max(base.patch, ...line.map((entry) => patchOf(entry.version)))
  const highestStable = released.length === 0 ? -1 : Math.max(...released)
  const patch = highestStable >= highestPatch ? highestStable + 1 : highestPatch
  const prefix = base.major + '.' + base.minor + '.' + patch
  const builds = line.filter((entry) => entry.channel === 'dev' && patchOf(entry.version) === patch)
  if (channel === 'stable') {
    if (released.includes(patch)) throw Error('Version already released: ' + prefix)
    if (builds.length === 0) throw Error('No dev build to release at ' + prefix)
    return prefix
  }
  const used = Math.max(0, ...line
    .filter((entry) => entry.channel === channel && patchOf(entry.version) === patch)
    .map((entry) => Number(semver.prerelease(entry.version)?.[1] ?? 0)))
  const version = prefix + '-' + channel + '.' + (used + 1)
  if (channel !== 'dev' && builds.length === 0) throw Error('No dev build to release at ' + prefix)
  // Channels live in separate indexes, so only their own versions must keep advancing.
  const newer = entries.filter((entry) => entry.channel === channel && semver.gte(entry.version, version))
  if (newer.length > 0) throw Error('Version would not advance the channel: ' + version + ' <= ' + newer[0]!.version)
  return version
}

/** Publish one version of the plugin in `cwd` and return the catalog row, or null when nothing changed. */
export function publish(options: {
  cwd?: string
  channel?: Channel
  runtime?: readonly string[]
  source?: string
  dryRun?: boolean
  log?: (message: string) => void
} = {}): Entry | null {
  const { cwd = process.cwd(), channel = 'dev', runtime, source, dryRun = false, log = console.log } = options
  if (!CHANNELS.includes(channel)) throw Error('Unknown channel: ' + channel)
  const commit = source ?? git(cwd, ['rev-parse', 'HEAD'])
  if (!OID.test(commit)) throw Error('Invalid source commit: ' + commit)
  const manifest = JSON.parse(git(cwd, ['show', commit + ':' + MANIFEST])) as { name: string; version: string }
  const range = supportRange(manifest)
  const lock = JSON.parse(git(cwd, ['show', commit + ':' + LOCK])) as {
    version?: string; packages?: Record<string, { version?: string; engines?: { dsh?: string } }>
  }
  if (!lock.packages?.['']) throw Error('Missing root lockfile metadata: ' + commit)
  if (lock.packages[''].engines?.dsh !== range) throw Error('package-lock.json and package.json disagree on engines.dsh: ' + commit)
  const files = runtime ?? ['lib/index.js', 'lib/client.js', 'cordis.patch.yml', MANIFEST, LOCK]
  const present = new Set(git(cwd, ['ls-tree', '-r', '--name-only', commit, '--', ...files]).split('\n'))
  for (const file of files) if (!present.has(file)) throw Error('Missing runtime file in ' + commit + ': ' + file)

  const baseline = manifest.version
  const line = lineOf(baseline)
  let dist = ''
  try {
    git(cwd, ['fetch', '--quiet', '--no-tags', 'origin', DIST + ':' + TRACKING])
    dist = git(cwd, ['rev-parse', TRACKING])
  } catch { dist = '' }
  // A plugin may keep its catalog under its package name; that file wins when it exists.
  const named = 'dsh-distributions.' + manifest.name + '.json'
  const catalog = dist !== '' && git(cwd, ['ls-tree', dist, '--', named]) !== '' ? named : CATALOG
  const entries = dist === '' ? [] : parseCatalog(git(cwd, ['show', dist + ':' + catalog]))
  // 版本线只能由 set-line 操作改动；手改 package.json 会被挡在这里。
  const current = publishedLine(entries)
  if (current !== '' && current !== line && !git(cwd, ['show', '-s', '--format=%B', commit]).includes(LINE_MARKER + line)) {
    throw Error('版本线属于发布流程，请用 line 操作从 ' + current + ' 切到 ' + line)
  }
  // 同一次提交重复发布时沿用已有版本，重跑不会产生新的预览号。
  const republished = entries.find((entry) => entry.channel === channel && entry.source === commit)
  if (republished) { log(republished.version + ' 已发布过该提交，跳过'); return republished }
  const version = nextVersion(baseline, entries, channel)
  // A dev push that leaves the runtime files untouched publishes nothing; releases are explicit.
  const fingerprint = (target: string): string => git(cwd, ['ls-tree', '-r', target, '--', ...files])
  const latest = entries.filter((entry) => entry.channel === 'dev').at(-1)
  if (channel === 'dev' && latest && fingerprint(latest.source) === fingerprint(commit)) {
    log('runtime unchanged since ' + latest.version + '; nothing to publish')
    return null
  }
  if (dryRun) { log(version + ' (dry run)'); return { version, source: commit, commit, channel } }

  let release = ''
  const tree = mkdtempSync(join(tmpdir(), 'dsh-publish-'))
  try {
    const env = { GIT_INDEX_FILE: join(tree, 'index'), ...IDENTITY }
    const next = { ...manifest, version }
    const nextLock = { ...lock, version, packages: { ...lock.packages, '': { ...lock.packages['']!, version } } }
    git(cwd, ['read-tree', commit], { env })
    for (const [file, contents] of [[MANIFEST, next], [LOCK, nextLock]] as const) {
      const blob = git(cwd, ['hash-object', '-w', '--stdin'], { input: JSON.stringify(contents, null, 2) + '\n', env })
      git(cwd, ['update-index', '--cacheinfo', '100644,' + blob + ',' + file], { env })
    }
    const indexTree = git(cwd, ['write-tree'], { env })
    release = git(cwd, ['commit-tree', indexTree, '-p', commit], {
      env, input: 'Publish ' + manifest.name + ' ' + version + '\n\nSource: ' + commit + '\nChannel: ' + channel + '\n',
    })
  } finally { rmSync(tree, { recursive: true, force: true }) }

  const publishedAt = Math.floor(Date.now() / 1000)
  const next = { format: 1, releases: [...entries, { version, source: commit, commit: release, publishedAt }] }
  const env = IDENTITY
  const blob = git(cwd, ['hash-object', '-w', '--stdin'], { input: JSON.stringify(next, null, 2) + '\n', env })
  // The distribution branch holds exactly one catalog, under the name this plugin uses.
  const catalogTree = git(cwd, ['mktree'], { input: '100644 blob ' + blob + '\t' + catalog + '\n' })
  const parents = dist === '' ? ['-p', release] : ['-p', dist, '-p', release]
  const head = git(cwd, ['commit-tree', catalogTree, ...parents], { env, input: 'Record ' + version + '\n' })
  git(cwd, ['push', '--quiet', 'origin', head + ':' + DIST])
  log(version + ': ' + release + ' <- ' + commit)
  return { version, source: commit, commit: release, channel, publishedAt }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const argv = process.argv.slice(2)
  const option = (name: string): string | undefined => {
    const index = argv.indexOf('--' + name)
    return index < 0 ? undefined : argv[index + 1]
  }
  publish({
    channel: (option('channel') ?? 'dev') as Channel,
    runtime: option('runtime')?.split(',').filter(Boolean),
    source: option('source'),
    dryRun: argv.includes('--dry-run'),
  })
}
