import { record } from './compat-runtime.ts'
import { WORKFLOW_MARKER } from './compat-smoke.ts'

function code(value: unknown, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw Error('Invalid compatibility result field')
  return '\x60' + value + '\x60'
}

export function markdownReport(jsonl: string, onlyPlugin?: string): string {
  const headers = ['日期', ...(onlyPlugin ? [] : ['插件']), '插件源码', 'DSH', '场景', '结果']
  const rows = [headers, headers.map(() => '---')]
  for (const [i, line] of jsonl.split('\n').entries()) {
    if (!line.trim()) continue
    try {
      const result = record(JSON.parse(line))
      if (result.schemaVersion !== 1 || result.evidence !== WORKFLOW_MARKER) throw Error('Unexpected compatibility result format')
      if ((onlyPlugin && result.plugin !== onlyPlugin) || result.status === 'not-applicable') continue
      if (!Array.isArray(result.stages)) throw Error('Missing test stages')
      const stages = result.stages.map(record)
      if (!stages.some(stage => ['install', 'config', 'boot', 'remove'].includes(String(stage.stage)))) continue
      if (result.status !== 'pass' && result.status !== 'fail') throw Error('Invalid test status')
      if (result.installMode !== 'local-directory' && result.installMode !== 'git-distribution') throw Error('Invalid installation mode')
      const version = /^[0-9][\w.+-]*$/
      const machine = /^[a-z0-9_]+$/
      const plugin = code(result.plugin, /^(@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/)
      const commit = result.commit === null ? '' : ' · ' + code(result.commit, /^[0-9a-f]{7,64}$/i)
      const source = code(result.version, version) + commit + (result.sourceDirty === true ? ' 工作树' : '')
      const installation = result.installMode === 'git-distribution' ? 'Git 分发' : '源码目录'
      const scene = [code(result.platform, machine) + ' ' + code(result.arch, machine), 'Node.js ' + code(result.node, version), installation, '安装、启动和卸载'].join('，')
      const issue = stages.find(stage => stage.status === 'fail')
      const date = new Date(String(result.startedAt)).toISOString().slice(0, 10)
      rows.push([date, ...(onlyPlugin ? [] : [plugin]), source, code(result.dsh, version), scene,
        result.status === 'pass' ? '通过' : '失败' + (issue ? '：' + code(issue.stage, /^[a-z-]+$/) : '')])
    } catch (error) {
      throw Error('Invalid compatibility record at line ' + (i + 1) + ': ' + (error as Error).message)
    }
  }
  if (rows.length === 2) throw Error('No matching tests in compatibility results')
  return rows.map(row => '| ' + row.join(' | ') + ' |').join('\n') + '\n'
}
