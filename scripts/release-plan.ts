import { appendFile, readFile } from 'node:fs/promises'
import { record } from './compat-runtime.ts'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkSupportBadge, projectVersions, readManifest, supportRange } from './project-versions.ts'

const dimensions = [
  ['linux-web', 'web', 'ubuntu-24.04'],
  ['macos-web', 'web', 'macos-15'],
  ['win-web', 'web', 'windows-2025'],
  ['macos-desktop', 'desktop', 'macos-15'],
  ['win-desktop', 'desktop', 'windows-2025'],
] as const

type Job = { target: string; runner: string; version: string; kind: 'install' | 'specialty' }

export async function releasePlan(manifest: Record<string, unknown>, downloads: Record<string, unknown>) {
  const scripts = record(manifest.scripts)
  const spec = record(manifest.dshTest).targets ?? ''
  if (typeof spec !== 'string') throw Error('dshTest.targets must be a string')
  const tokens = spec.toLowerCase().split(/[\s,+]+/).filter(Boolean)
  const hasSuite = (group: string) => typeof scripts['test:' + group] === 'string' && Boolean((scripts['test:' + group] as string).trim())
  if (!tokens.length && (hasSuite('web') || hasSuite('desktop'))) throw Error('Declare the plugin platforms in dshTest.targets')
  const selected = new Set<string>()
  for (const token of tokens) {
    const matches = dimensions.filter(([target, group]) => token === target || token === group || token === 'all')
    if (!matches.length) throw Error('Unknown test target: ' + token)
    for (const [target] of matches) selected.add(target)
  }
  const plan = { web: [] as Job[], desktop: [] as Job[] }
  for (const group of ['web', 'desktop'] as const) {
    const targets = dimensions.filter(([target, suite]) => suite === group && selected.has(target) && hasSuite(group))
    if (group === 'desktop' && !targets.length) continue
    const versions = await projectVersions(manifest, group)
    if (!targets.length) {
      for (const version of versions) plan.web.push({ target: 'linux-cli', runner: 'ubuntu-24.04', version, kind: 'install' })
      continue
    }
    for (const [target, , runner] of targets) {
      for (const version of versions) {
        if (group === 'desktop') {
          const checksum = record(downloads[version])[target === 'win-desktop' ? 'windows' : 'macos']
          if (typeof checksum !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(checksum)) {
            throw Error('No official Desktop download registered for ' + target + ' at ' + version)
          }
        }
        plan[group].push({ target, runner, version, kind: 'specialty' })
      }
    }
  }
  return plan
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const output = process.env.GITHUB_OUTPUT
  if (!output) throw Error('GITHUB_OUTPUT is required')
  const downloads = record(JSON.parse(await readFile(new URL('../.github/actions/setup-dsh-desktop/releases.json', import.meta.url), 'utf8')))
  const cwd = process.cwd()
  const manifest = await readManifest(cwd)
  await checkSupportBadge(cwd, supportRange(manifest))
  const plan = await releasePlan(manifest, downloads)
  await appendFile(output, 'web=' + JSON.stringify(plan.web) + '\ndesktop=' + JSON.stringify(plan.desktop) + '\n')
}
