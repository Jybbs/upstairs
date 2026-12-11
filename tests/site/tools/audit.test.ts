import { realpath } from 'node:fs/promises'
import { join }     from 'node:path'

import { $ }                             from 'bun'
import { describe, expect, it as plain } from 'vitest'

import { findingsOf }            from '../../../docs/.vitepress/tools/audit.ts'
import { ROOT }                  from '../common/reads.ts'
import { it as scratched }       from '../common/scratch.ts'
import { type TaskRun, runTask } from '../common/tasks.ts'

const ANOTHER   = 'GHSA-0000-0000-0000'
const BUN       = ['audit']
const TOOLS     = [['ls', '--current', '--json'], ['run', 'docs/.vitepress/tools/audit.ts']]
const DENY      = ['deny', '--locked', '--manifest-path', 'rust/Cargo.toml']
const LIFTED    = 'GHSA-1111-1111-1111'
const PATCHED   = 'GHSA-3h5v-q93c-6h6q'
const SARIF     = ['audit', '--format', 'sarif']
const RUST      = 'rust@1.100.0 is a tool the audit cannot check, so list it in AUDIT_UNCHECKED beside its reason'
const UNPATCHED = 'GHSA-fc5q-39xc-vjpf'

/**
 * An advisory in the shape `GET /advisories/<id>` answers with, holding one
 * vulnerability per package name and the first release patching it.
 */
const advisory = (...vulnerabilities: [string, string | null][]): string => JSON.stringify({
  vulnerabilities: vulnerabilities.map(([name, first_patched_version]) =>
    ({ first_patched_version, package: { ecosystem: 'npm', name } }))
})

const ANSWERS = {
  [ANOTHER]   : advisory(['picomatch', null]),
  [LIFTED]    : advisory(['picomatch', null], ['picomatch', '4.0.8']),
  [PATCHED]   : advisory(['ws', '5.2.4'], ['ws', '8.17.1']),
  [UNPATCHED] : advisory(['picomatch', null])
}
const CARGO = [
  [...DENY, 'check', 'advisories', 'bans', 'sources'],
  [...DENY, '--target', 'wasm32-unknown-unknown', 'check', 'licenses']
]

/**
 * Writes each advisory `ANSWERS` holds into `advisories/<id>` under the case's
 * `scratch` folder, which `gh api` reads as `STAND_IN_REMOTE`.
 */
const it = scratched.extend('advisories', { auto: true }, async ({ scratch }) => {
  await Promise.all(Object.entries(ANSWERS)
    .map(([id, answer]) => Bun.write(join(scratch, 'advisories', id), answer)))
})

/**
 * Runs `lock:audit` from `dir` with `AUDIT_IGNORE` set to `ignore`, where `gh
 * api /advisories/<id>` runs its `--jq` filter over the advisory `ANSWERS`
 * holds for that ID and fails for any other, and each other call exits with
 * the status in `exit` at its place among every call, the `gh api` calls
 * counted, the last repeating.
 */
const raw = (
  dir    : string,
  ignore : string,
  args   : string[]          = [],
  exit   : number | number[] = 0
): Promise<TaskRun> => runTask('lock/audit', dir, {
  AUDIT_IGNORE    : ignore,
  STAND_IN_CALLS  : join(dir, 'calls'),
  STAND_IN_REMOTE : dir
}, args, exit)

/**
 * Runs `raw` with the SARIF report's call, which opens every run and exits 0,
 * left out of `exit` and of the run's `calls`, which the SARIF case alone
 * asserts through `raw`.
 */
const run = async (
  dir    : string,
  ignore : string,
  args   : string[]          = [],
  exit   : number | number[] = 0
): Promise<TaskRun> => {
  const result = await raw(dir, ignore, args, typeof exit === 'number' ? exit : [0, ...exit])
  return { ...result, calls: result.calls.slice(1) }
}

/**
 * Writes the `mise ls --current --json` report the stand-in prints, listing
 * each of `names` as a tool at 1.8.2 that `.mise/config.toml` pins.
 */
const pinned = async (scratch: string, ...names: string[]) => {
  const source = { path: join(await realpath(scratch), '.mise/config.toml') }
  await Bun.write(join(scratch, 'ls.json'), JSON.stringify(
    Object.fromEntries(names.map(name => [name, [{ source, version: '1.8.2' }]]))
  ))
}

describe.concurrent('lock:audit', () => {
  it('runs the plain audit given an empty list', async ({ expect, scratch }) =>
    expect(await run(scratch, '')).toMatchObject({ calls: [...TOOLS, BUN, ...CARGO], code: 0, stderr: '' }))

  it('writes the SARIF report ahead of the audits and carries on where it exits 1 for an advisory',
    async ({ expect, scratch }) => {
      const result = await raw(scratch, '', [], [1, 0])
      expect(result).toMatchObject({ calls: [SARIF, ...TOOLS, BUN, ...CARGO], code: 0 })
      expect(await Bun.file(join(scratch, '.cache/ci/audit.sarif')).exists()).toBe(true)
    })

  it('stops where the SARIF report fails with a usage error', async ({ expect, scratch }) =>
    expect(await raw(scratch, '', [], 2)).toMatchObject({ calls: [SARIF], code: 1 }))

  it('audits only the tools the project config pins, whichever path the checkout is reached by',
    async ({ expect, scratch }) => {
      const config = join(await realpath(scratch), '.mise/config.toml')
      const tool   = (path: string, version: string) => [{ source: { path }, version }]
      await Bun.write(join(scratch, 'ls.json'), JSON.stringify({
        jq   : tool(config, '1.8.2'),
        node : tool('/Users/someone/.config/mise/config.toml', '20.0.0')
      }))
      expect(await run(scratch, '')).toMatchObject({
        calls: [TOOLS[0], ['audit', '--json', 'jq@1.8.2'], TOOLS[1], BUN, ...CARGO],
        code: 0
      })
    })

  it('hands audit.ts the reports mise audit prints where it exits 1 for an advisory it found',
    async ({ expect, scratch }) => {
      const found = { aliases: [], fixed: [], id: 'CVE-2026-0001', summary: 'A flaw', tool: 'jq', version: '1.8.2' }
      await pinned(scratch, 'jq')
      const unchecked = { tool: 'zizmor', version: '1.33.1' }
      await Bun.write(join(scratch, 'audit/jq@1.8.2.json'), JSON.stringify({ unchecked: [unchecked], vulnerabilities: [found] }))
      expect(await run(scratch, '', [], [0, 1, 0])).toMatchObject({
        calls : [TOOLS[0], ['audit', '--json', 'jq@1.8.2'], TOOLS[1], BUN, ...CARGO],
        code  : 0
      })
      expect(JSON.parse(await Bun.file(join(scratch, 'calls.stdin')).text()))
        .toEqual({ latest: [], unchecked: [unchecked], vulnerabilities: [found] })
    })

  it('fails where mise audit exits 1 for a tool with an empty report, however many advisories another tool has',
    async ({ expect, scratch }) => {
      await pinned(scratch, 'node', 'jq')
      await Bun.write(join(scratch, 'audit/node@1.8.2.json'), JSON.stringify({
        unchecked       : [],
        vulnerabilities : [{ aliases: [], fixed: [], id: 'CVE-2026-0001', summary: 'A flaw', tool: 'node', version: '1.8.2' }]
      }))
      await Bun.write(join(scratch, 'audit/jq@1.8.2.json'), JSON.stringify({ unchecked: [], vulnerabilities: [] }))
      expect(await run(scratch, 'CVE-2026-0001 A flaw', [], [0, 1, 1])).toMatchObject({
        calls : [TOOLS[0], ['audit', '--json', 'node@1.8.2'], ['audit', '--json', 'jq@1.8.2']],
        code  : 1
      })
    })

  it('audits a tool with a listed advisory at its newest release and hands audit.ts the IDs it reports',
    async ({ expect, scratch }) => {
      await pinned(scratch, 'jq', 'node')
      const found = { aliases: ['GHSA-aaaa-aaaa-aaaa'], fixed: [], id: 'CVE-2026-0001', summary: 'A flaw', tool: 'jq', version: '1.8.2' }
      const audit = (vulnerabilities: object[]) => JSON.stringify({ unchecked: [], vulnerabilities })
      await Bun.write(join(scratch, 'audit/jq@1.8.2.json'), audit([found]))
      await Bun.write(join(scratch, 'audit/outside/jq@1.9.0.json'), audit([{ ...found, aliases: [], id: 'CVE-2026-0002' }]))
      await Bun.write(join(scratch, 'audit/node@1.8.2.json'), audit([]))
      await Bun.write(join(scratch, 'latest/jq'), '1.9.0\n')
      expect(await run(scratch, 'CVE-2026-0001\tA flaw', [], [0, 1, 0, 0, 1, 0])).toMatchObject({
        calls: [
          TOOLS[0],
          ['audit', '--json', 'jq@1.8.2'],
          ['audit', '--json', 'node@1.8.2'],
          ['latest', 'jq'],
          ['-C', '/', 'audit', '--json', 'jq@1.9.0'],
          TOOLS[1],
          [...BUN, '--ignore=CVE-2026-0001'],
          ...CARGO
        ]
      })
      expect(JSON.parse(await Bun.file(join(scratch, 'calls.stdin')).text()).latest)
        .toEqual([{ ids: ['CVE-2026-0002'], tool: 'jq', version: '1.9.0' }])
    })

  it('passes --ignore for an advisory ID that is no GHSA ID without asking gh about it',
    async ({ expect, scratch }) =>
      expect(await run(scratch, 'CVE-2023-30581 A flaw')).toMatchObject({
        calls: [...TOOLS, [...BUN, '--ignore=CVE-2023-30581'], ...CARGO],
        code: 0
      }))

  it(
    'reads each listed advisory and passes --ignore for each no release patches, ahead of further arguments',
    async ({ expect, scratch }) =>
      expect(await run(scratch, `${UNPATCHED} A ReDoS\n\n${ANOTHER} Another\n`, ['--json']))
        .toMatchObject({
          code   : 0,
          stderr : '',
          calls  : [
            ['api', `/advisories/${UNPATCHED}`],
            ['api', `/advisories/${ANOTHER}`],
            ...TOOLS,
            [...BUN, `--ignore=${ANOTHER}`, `--ignore=${UNPATCHED}`, '--json'],
            ...CARGO
          ]
        })
  )

  it(
    'fails before either audit, naming each entry to delete and its patched release',
    async ({ expect, scratch }) =>
      expect(await run(scratch, `${PATCHED} patched\n${UNPATCHED} unpatched\n${LIFTED} patched\n`))
        .toMatchObject({
          code   : 1,
          stderr : `lock:audit found a release patching ${PATCHED}, so delete its line from AUDIT_IGNORE in `
                 + '.mise/config.toml and lift ws to 5.2.4, ws to 8.17.1\n'
                 + `lock:audit found a release patching ${LIFTED}, so delete its line from AUDIT_IGNORE in `
                 + '.mise/config.toml and lift picomatch to 4.0.8\n',
          calls  : [
            ['api', `/advisories/${PATCHED}`],
            ['api', `/advisories/${UNPATCHED}`],
            ['api', `/advisories/${LIFTED}`]
          ]
        })
  )

  it('fails before either audit where gh cannot read a listed advisory', async ({ expect, scratch }) =>
    expect(await run(scratch, 'GHSA-xxxx-xxxx-xxxx unknown'))
      .toMatchObject({ calls: [['api', '/advisories/GHSA-xxxx-xxxx-xxxx']], code: 1 }))

  it.for<[string, number[], string[][]]>([
    ['the tool audit', [0, 3], TOOLS],
    ['bun audit', [0, 0, 3], [...TOOLS, BUN]],
    ['the first cargo-deny check', [0, 0, 0, 3], [...TOOLS, BUN, CARGO[0]]]
  ])(
    'exits with the status of %s where it fails, running nothing after it',
    async ([, exit, calls], { expect, scratch }) =>
      expect(await run(scratch, '', [], exit)).toMatchObject({ calls, code: 3 })
  )
})

describe('findingsOf', () => {
  const audit = {
    latest          : [],
    unchecked       : [{ tool: 'rust', version: '1.100.0' }],
    vulnerabilities : [{
      aliases : ['GHSA-aaaa-aaaa-aaaa'],
      fixed   : [],
      id      : 'CVE-2026-0001',
      summary : 'A flaw',
      tool    : 'jq',
      version : '1.8.2'
    }]
  }
  const FLAW  = 'jq@1.8.2 has the advisory CVE-2026-0001, A flaw, so lift the tool or list the advisory '
              + 'in AUDIT_IGNORE beside its reason'

  plain.for<[string, string, string, string[]]>([
    ['an advisory and a tool nothing names', '', '', [FLAW, RUST]],
    ['only the tool where AUDIT_IGNORE lists the advisory by its ID', 'CVE-2026-0001 A flaw\n', '', [RUST]],
    ['only the tool where AUDIT_IGNORE lists the advisory by an alias', 'GHSA-aaaa-aaaa-aaaa A flaw\n', '', [RUST]],
    ['only the advisory where AUDIT_UNCHECKED names the tool', '', 'rust Not looked up\n', [FLAW]],
    ['nothing where each is listed', 'CVE-2026-0001 A flaw', 'rust Not looked up', []]
  ])('reports %s', ([, ignore, unchecked, findings]) =>
    expect(findingsOf(audit, ignore, unchecked)).toEqual(findings))

  plain('reports an advisory summary on one line, a carriage return and a line break folded into spaces', () =>
    expect(findingsOf(
      { ...audit, unchecked: [], vulnerabilities: [{ ...audit.vulnerabilities[0], summary: 'A flaw\r\r**Note:**\nmore ' }] },
      '',
      ''
    )).toEqual([
      'jq@1.8.2 has the advisory CVE-2026-0001, A flaw **Note:** more, so lift the tool or list the advisory '
      + 'in AUDIT_IGNORE beside its reason'
    ]))

  plain('reports a listed advisory a release patches, naming the tool and the release to lift to', () =>
    expect(findingsOf(
      { ...audit, vulnerabilities: [{ ...audit.vulnerabilities[0], fixed: ['1.8.3', '1.9.0'] }] },
      'CVE-2026-0001 A flaw',
      'rust Not looked up'
    )).toEqual([
      'a release patching CVE-2026-0001, so delete its line from AUDIT_IGNORE in .mise/config.toml and lift jq to 1.8.3'
    ]))

  plain.for<[string, { ids: string[], tool: string, version: string }, string[]]>([
    ['the newest release reports neither its ID nor an alias', { ids: ['CVE-2026-0002'], tool: 'jq', version: '1.9.0' }, [
      'a release patching CVE-2026-0001, so delete its line from AUDIT_IGNORE in .mise/config.toml and lift jq to 1.9.0'
    ]],
    ['the newest release still reports its ID', { ids: ['CVE-2026-0001'], tool: 'jq', version: '1.9.0' }, []],
    ['the newest release still reports an alias', { ids: ['GHSA-aaaa-aaaa-aaaa'], tool: 'jq', version: '1.9.0' }, []],
    ['only another tool has a newest release', { ids: [], tool: 'node', version: '30.0.0' }, []]
  ])('reports a listed advisory where %s', ([, latest, findings]) =>
    expect(findingsOf({ ...audit, latest: [latest] }, 'CVE-2026-0001 A flaw', 'rust Not looked up')).toEqual(findings))
})

scratched('exits 1 naming each finding the audit holds', async ({ scratch }) => {
  const stdin = new Response(JSON.stringify({
    latest          : [],
    unchecked       : [{ tool: 'rust', version: '1.100.0' }, { tool: 'zizmor', version: '1.33.1' }],
    vulnerabilities : [{ aliases: [], fixed: [], id: 'CVE-2026-0001', summary: 'A flaw', tool: 'jq', version: '1.8.2' }]
  }))
  const run   = await $`bun run ${join(ROOT, 'docs/.vitepress/tools/audit.ts')} < ${stdin}`
    .cwd(scratch)
    .env({ ...process.env, AUDIT_IGNORE: 'CVE-2026-0001 A flaw', AUDIT_UNCHECKED: 'rust Not looked up' })
    .nothrow()
    .quiet()
  expect([run.exitCode, run.stderr.toString()]).toEqual([
    1,
    'lock:audit found zizmor@1.33.1 is a tool the audit cannot check, so list it in AUDIT_UNCHECKED beside its reason\n'
  ])
})
