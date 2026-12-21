import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import semver from 'semver'
import { exactVersion, matchesHost, record } from './compat-runtime.ts'

export const readManifest = async (dir: string) => record(JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')))

export function supportRange(manifest: Record<string, unknown>): string {
  const range = record(manifest.engines).dsh
  const options: semver.RangeOptions = { includePrerelease: true }
  if (typeof range !== 'string' || !range.trim() || !semver.validRange(range, options)) throw Error('Declare a valid engines.dsh range')
  if (range.includes('||') || !semver.minVersion(range, options)) {
    throw Error('engines.dsh 必须是单个版本或连续区间，例如 >=0.2.2-rc.5 <=0.3.0-rc.4；不要用 || 拼接版本')
  }
  return range
}

export function supportBadge(range: string): string {
  const encode = (text: string) => encodeURIComponent(text.replaceAll('-', '--').replaceAll('_', '__'))
  return '[![DSH ' + range + '](https://img.shields.io/badge/DSH-' + encode(range) + '-6d28d9)](docs/compatibility.md)'
}

export async function checkSupportBadge(dir: string, range: string): Promise<void> {
  const readme = await readFile(join(dir, 'README.md'), 'utf8')
  if (!readme.split(/\r?\n/).includes(supportBadge(range))) {
    throw Error('README.md 的 DSH 版本徽章与 engines.dsh 不一致。用 dsh-plugin-tools compat badge 生成当前徽章。')
  }
}

let published: Promise<string[]> | undefined
function publishedWebVersions(): Promise<string[]> {
  published ??= fetch('https://registry.npmjs.org/@deepseek-ai%2fdsh', {
    headers: { Accept: 'application/vnd.npm.install-v1+json' }, signal: AbortSignal.timeout(12_000),
  }).then(async response => {
    if (!response.ok) throw Error('DSH npm registry returned HTTP ' + response.status)
    return Object.keys(record(record(await response.json()).versions))
  })
  return published
}

export async function projectVersions(manifest: Record<string, unknown>, group: 'web' | 'desktop', offline = false): Promise<string[]> {
  const range = supportRange(manifest)
  const field = group + 'Versions'
  const configured = record(manifest.dshTest)[field]
  if (configured !== undefined) {
    if (!Array.isArray(configured) || !configured.length || configured.some(version => typeof version !== 'string')) {
      throw Error('dshTest.' + field + ' must list exact DSH versions')
    }
    const versions = [...new Set(configured.map(version => exactVersion(version)))].sort(semver.compare)
    if (versions.length > 2 || versions.some(version => !matchesHost(version, range))) {
      throw Error('dshTest.' + field + ' must list one or two versions allowed by engines.dsh')
    }
    return versions
  }
  if (semver.valid(range) === range) return [exactVersion(range)]
  if (group === 'desktop' || offline) throw Error('Set dshTest.' + field + ' to the supported version endpoints')
  const versions = (await publishedWebVersions()).filter(version => semver.valid(version) === version && !version.includes('+') && matchesHost(version, range)).sort(semver.compare)
  const lowest = versions[0]
  const highest = versions.at(-1)
  if (!lowest || !highest) throw Error('No published DSH version matches ' + range)
  return [...new Set([lowest, highest])]
}
