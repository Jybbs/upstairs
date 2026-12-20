import { globSync } from 'node:fs'
import { join } from 'node:path'

import { $ } from 'bun'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import * as lift from '../../../docs/.vitepress/tools/lift.ts'
import { ROOT } from '../common/reads.ts'
import { it } from '../common/scratch.ts'

const CHECKOUT = 'a'.repeat(40)
const CODEQL = 'd'.repeat(40)
/**
 * The checks a case fails, each beside the texts that fail it, here the
 * `typescript` and `serde` lifts.
 */
const FAILING = { 'crate:test': ['=1.0.230'], 'site:check': ['"7.0.2"'] }
const LIFTED = 'c'.repeat(40)
const MISE = 'b'.repeat(40)
const NEWEST: Record<string, string> = {
  '@types/bun': '1.4.5',
  '@vitest/coverage-istanbul': '5.1.1',
  '@zag-js/dialog': '1.50.0',
  '@zag-js/tabs': '1.49.1',
  bun: '1.4.6',
  'github:wasm-bindgen/wasm-bindgen': '0.2.132',
  katex: '0.19.2',
  rust: '1.100.0',
  serde: '1.0.230',
  sgp4: '2.4.0',
  typescript: '7.0.2',
  vitepress: '2.0.0-alpha.21',
  vitest: '5.1.2',
  'wasm-bindgen': '0.2.131',
  zizmor: '1.31.9'
}
const SEEDED = {
  '.github/actions/provision/action.yml': `runs:\n  steps:\n    - uses : jdx/mise-action@${MISE} # v5.2.7\n`,

  '.github/workflows/ci.yml': [
    'jobs:',
    '  check:',
    '    steps:',
    `      - uses : actions/checkout@${CHECKOUT} # v7.0.1`,
    `      - uses : jdx/mise-action@${MISE} # v5.2.7`,
    `      - uses : jdx/mise-action@${MISE} # v5.2.7`,
    ''
  ].join('\n'),

  '.mise/config.toml': [
    '[tools]',
    '"github:wasm-bindgen/wasm-bindgen" = "0.2.130"',
    'rust                               = { profile = "minimal", version = "1.99.1" }',
    'zizmor                             = "1.32.0"',
    ''
  ].join('\n'),

  'package.json': `${JSON.stringify(
    {
      dependencies: { katex: '0.19.1', vitepress: '2.0.0-alpha.21' },
      devDependencies: { typescript: '6.0.3' },
      overrides: { katex: '0.19.1' }
    },
    null,
    2
  )}\n`,

  'rust/Cargo.toml': [
    '[dependencies]',
    'sgp4         = "=2.4.0"',
    'wasm-bindgen = "=0.2.130"',
    '',
    '[dev-dependencies]',
    'serde = { features = ["derive"], version = "=1.0.229" }',
    ''
  ].join('\n')
}
/**
 * Reads the newest release `NEWEST` records for `name` as a release the
 * window holds nothing back from.
 */
const released = async (name: string): Promise<lift.Released> => ({ newest: NEWEST[name], waiting: [] })
/**
 * The newest release `NEWEST` records for `name`, where it stands past `current`.
 */
const past = (name: string, current: string) => name in NEWEST && Bun.semver.order(NEWEST[name], current) > 0

/**
 * The registries a case reads in place of the live ones, answering from the
 * manifests of the repository at `root` as the tools would, where only
 * `github/codeql-action` and `jdx/mise-action` stand behind their newest
 * releases.
 */
const registriesAt = (root: string): lift.Registries => ({
  action: async name =>
    ['github/codeql-action', 'jdx/mise-action'].includes(name) ? { tag: 'v5.2.9', sha: LIFTED } : undefined,
  crate: released,
  pack: released,

  tools: async () => {
    const { tools } = Bun.TOML.parse(await Bun.file(join(root, '.mise/config.toml')).text()) as {
      tools: Record<string, string | { version: string }>
    }
    return new Map(
      Object.entries(tools)
        .map(
          ([name, requirement]) => [name, typeof requirement === 'string' ? requirement : requirement.version] as const
        )
        .filter(([name, current]) => past(name, current))
        .map(([name, current]) => [name, { current, newest: NEWEST[name] }])
    )
  }
})

/**
 * A scratch repository holding `SEEDED` in one commit, where a trial's `mise`
 * calls go to a stand-in recording each and failing a check where the tree it
 * runs in holds a text the case names. Git runs for real.
 */
class Repo {
  readonly calls: string[][] = []
  readonly registries: lift.Registries

  constructor(
    readonly root: string,
    readonly failing: Record<string, string[]> = {}
  ) {
    this.registries = registriesAt(root)
  }

  static async seeded(dir: string, failing?: Record<string, string[]>): Promise<Repo> {
    const repo = new Repo(dir, failing)
    await repo.git('init', '--quiet')
    await repo.commit(SEEDED)
    return repo
  }

  /**
   * Runs `git` for real and answers every
   * `mise` call, exiting 1 where every text `failing` lists beside the call's
   * last argument sits in one of the trial's manifests.
   */
  readonly run: lift.Run = async (command, cwd, env) => {
    if (command[0] !== 'mise') return lift.shell(command, cwd, env)
    this.calls.push(command)
    const texts = await Promise.all(Object.keys(SEEDED).map(path => Bun.file(join(cwd, path)).text()))
    const fails = this.failing[command.at(-1)!]?.every(text => texts.some(file => file.includes(text)))
    return { exitCode: fails ? 1 : 0, output: fails ? `${command.at(-1)} failed` : '' }
  }

  /**
   * Writes each of `files` into the repository and commits them.
   */
  async commit(files: Record<string, string>) {
    for (const [path, text] of Object.entries(files)) await Bun.write(join(this.root, path), text)
    await this.git('add', '--all')
    await this.git('-c', 'user.email=lift@upstairs.fyi', '-c', 'user.name=lift', 'commit', '-qm', 'seed')
  }

  git(...args: string[]): Promise<string> {
    return $`git ${args}`.cwd(this.root).quiet().text()
  }

  lift(...args: string[]): Promise<string> {
    return lift.lift(args, this.root, this.registries, this.run)
  }

  read(path: string): Promise<string> {
    return Bun.file(join(this.root, path)).text()
  }
}

/**
 * The cell each row of a table holds in `column`, counted from the end where
 * negative.
 */
const columnOf = (table: string, column: number) => table.split('\n').map(row => row.split(/\s{2,}/).at(column))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe.concurrent('lift', () => {
  it('lists each pin behind its newest release, linked pins at the lower newest', async ({ expect, scratch }) =>
    expect(await (await Repo.seeded(scratch)).lift()).toMatchInlineSnapshot(`
        "SOURCE   PIN                               CURRENT  NEWEST   HOLD
        actions  jdx/mise-action                   v5.2.7   v5.2.9
        bun      katex                             0.19.1   0.19.2
        bun      typescript                        6.0.3    7.0.2
        cargo    serde                             1.0.229  1.0.230
        cargo    wasm-bindgen                      0.2.130  0.2.131
        mise     github:wasm-bindgen/wasm-bindgen  0.2.130  0.2.131
        mise     rust                              1.99.1   1.100.0"
      `))

  it.for([{ args: [] }, { args: ['--try'] }])(
    'lists beneath the table of lifts under $args each release the window holds back',
    async ({ args }, { expect, scratch }) => {
      const repo = await Repo.seeded(scratch)
      const waiting = [{ clears: '2026-12-04T10:00:00.000Z', version: '0.19.3' }]
      const pack = async (name: string) => (name === 'katex' ? { newest: '0.19.1', waiting } : released(name))
      const text = await lift.lift(args, repo.root, { ...repo.registries, pack }, repo.run)
      expect(text.split('\n').slice(-3)).toEqual([
        '',
        'SOURCE  PIN    WAITING  CLEARS',
        'bun     katex  0.19.3   2026-12-04T10:00:00.000Z'
      ])
      expect(text).not.toMatch(/katex +0\.19\.1 +0\.19\.\d/)
    }
  )

  it('records a hold, which holds the pin linked to the one named out of a trial', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    const table = await repo.lift('--try', '--hold', 'wasm-bindgen', 'Waits', 'on', 'the', 'bindings')
    expect(await repo.read(lift.HOLDS)).toBe('wasm-bindgen = "Waits on the bindings"\n')
    expect(columnOf(table, -1)).toEqual(['TRIAL', 'passes', 'passes', 'passes', 'passes', 'held', 'held', 'passes'])
    expect(columnOf(table, -2).slice(5, 7)).toEqual(['Waits on the bindings', 'Waits on the bindings'])
  })

  it('lifts and holds bun and its types as one pin, at the lower newest', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    const manifest = JSON.parse(SEEDED['package.json'])
    await repo.commit({
      '.mise/config.toml': SEEDED['.mise/config.toml'].replace('[tools]', '[tools]\nbun = "1.4.4"'),
      'package.json': `${JSON.stringify(
        {
          ...manifest,
          devDependencies: { '@types/bun': '1.4.4', ...manifest.devDependencies }
        },
        null,
        2
      )}\n`
    })
    const bun = (table: string) => table.split('\n').filter(row => / (@types\/)?bun /.test(row))
    expect(bun(await repo.lift())).toEqual([
      expect.stringMatching(/^bun +@types\/bun +1\.4\.4 +1\.4\.5$/),
      expect.stringMatching(/^mise +bun +1\.4\.4 +1\.4\.5$/)
    ])
    expect(bun(await repo.lift('--hold', '@types/bun', 'Waits')).map(row => row.endsWith('Waits'))).toEqual([
      true,
      true
    ])
    await Bun.write(join(scratch, lift.HOLDS), '')
    await repo.lift('--write')
    expect(await repo.read('.mise/config.toml')).toContain('bun = "1.4.5"')
    expect(JSON.parse(await repo.read('package.json')).devDependencies['@types/bun']).toBe('1.4.5')
  })

  it('shows no row for a tool above the floor of its set, whose hold still holds the set', async ({
    expect,
    scratch
  }) => {
    const repo = await Repo.seeded(scratch)
    const manifest = JSON.parse(SEEDED['package.json'])
    await repo.commit({
      '.mise/config.toml': SEEDED['.mise/config.toml'].replace('[tools]', '[tools]\nbun = "1.4.6"'),
      'package.json': `${JSON.stringify(
        {
          ...manifest,
          devDependencies: { '@types/bun': '1.4.4', ...manifest.devDependencies }
        },
        null,
        2
      )}\n`
    })
    const bun = (table: string) => table.split('\n').filter(row => / (@types\/)?bun /.test(row))
    expect(bun(await repo.lift())).toEqual([expect.stringMatching(/^bun +@types\/bun +1\.4\.4 +1\.4\.5$/)])
    expect(bun(await repo.lift('--hold', 'bun', 'Waits')).map(row => row.endsWith('Waits'))).toEqual([true])
    await Bun.write(join(scratch, lift.HOLDS), '')
    await repo.lift('--write')
    expect(await repo.read('.mise/config.toml')).toContain('bun = "1.4.6"')
    expect(JSON.parse(await repo.read('package.json')).devDependencies['@types/bun']).toBe('1.4.5')
  })

  it('names a pin whose required metadata is missing', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    const action = async () => ({ tag: 'v8.0.0', sha: '' })
    const table = await lift.lift(['--try'], scratch, { ...repo.registries, action }, repo.run)
    expect(table).toMatch(/^actions +jdx\/mise-action .* fails write jdx\/mise-action$/m)
    expect(table).toMatch(/^cargo /m)
  })

  it('lifts a package under overrides alone from the registry, running no bun update on it', async ({
    expect,
    scratch
  }) => {
    const repo = await Repo.seeded(scratch)
    const manifest = JSON.parse(SEEDED['package.json'])
    await repo.commit({
      'package.json': `${JSON.stringify({ ...manifest, overrides: { ...manifest.overrides, ws: '8.23.0' } }, null, 2)}\n`
    })
    const registries = {
      ...repo.registries,
      pack: async (name: string) => (name === 'ws' ? { newest: '8.23.1', waiting: [] } : released(name))
    }
    const updated: string[][] = []
    const run: lift.Run = async (command, cwd, env) => {
      if (command[0] === 'bun') updated.push(command)
      return repo.run(command, cwd, env)
    }
    expect(await lift.lift([], scratch, registries, run)).toMatch(/^bun +ws +8\.23\.0 +8\.23\.1/m)
    await lift.lift(['--write'], scratch, registries, run)
    expect(JSON.parse(await repo.read('package.json')).overrides.ws).toBe('8.23.1')
    expect(updated.flat()).not.toContain('ws')
  })

  it('lifts and holds each tied package set as one pin, at the lowest newest among its members', async ({
    expect,
    scratch
  }) => {
    const repo = await Repo.seeded(scratch)
    const manifest = JSON.parse(SEEDED['package.json'])
    await repo.commit({
      'package.json': `${JSON.stringify(
        {
          ...manifest,
          devDependencies: {
            ...manifest.devDependencies,
            '@vitest/coverage-istanbul': '5.1.0',
            '@zag-js/dialog': '1.49.0',
            '@zag-js/tabs': '1.49.0',
            vitest: '5.1.0'
          }
        },
        null,
        2
      )}\n`
    })
    const tied = (table: string) => table.split('\n').filter(row => /@zag-js|vitest/.test(row))
    expect(tied(await repo.lift()).map(row => row.split(/\s{2,}/).slice(1))).toEqual([
      ['@vitest/coverage-istanbul', '5.1.0', '5.1.1'],
      ['vitest', '5.1.0', '5.1.1'],
      ['@zag-js/dialog', '1.49.0', '1.49.1'],
      ['@zag-js/tabs', '1.49.0', '1.49.1']
    ])
    expect(tied(await repo.lift('--hold', '@zag-js/tabs', 'Waits')).map(row => row.endsWith('Waits'))).toEqual([
      false,
      false,
      true,
      true
    ])
    await Bun.write(join(scratch, lift.HOLDS), '')
    await repo.lift('--write')
    const pins = JSON.parse(await repo.read('package.json')).devDependencies
    expect([pins['@zag-js/dialog'], pins['@zag-js/tabs'], pins.vitest, pins['@vitest/coverage-istanbul']]).toEqual([
      '1.49.1',
      '1.49.1',
      '5.1.1',
      '5.1.1'
    ])
  })

  it('reads a hold recorded by an earlier run into the table', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    await Bun.write(join(scratch, lift.HOLDS), 'rust = "Waits on the toolchain"\n')
    expect((await repo.lift()).split('\n').at(-1)).toMatch(/rust .* Waits on the toolchain$/)
  })

  it('replaces the reason an earlier hold on the same pin recorded', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    await repo.lift('--hold', 'rust', 'Waits')
    await repo.lift('--hold', 'katex', 'Waits', 'on', 'KaTeX')
    await repo.lift('--hold', 'rust', 'Waits', 'longer')
    expect(await repo.read(lift.HOLDS)).toBe('rust = "Waits longer"\nkatex = "Waits on KaTeX"\n')
  })

  it('refuses to try or write over a change the last commit lacks', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    const edited = SEEDED['.mise/config.toml'].replace('"1.99.1"', '"1.99.2"')
    await Bun.write(join(scratch, '.mise/config.toml'), edited)
    await expect(repo.lift('--write')).rejects.toThrow(/refusing a change to \.mise\/config\.toml$/)
    expect(await repo.read('.mise/config.toml')).toBe(edited)
    expect(repo.calls).toEqual([])
  })

  it('tries the lifts over a hold changed since the last commit', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    await repo.commit({ [lift.HOLDS]: 'rust = "Waits"\n' })
    await Bun.write(join(scratch, lift.HOLDS), 'rust = "Waits longer"\n')
    expect((await repo.lift('--try')).split('\n').at(-1)).toMatch(/rust .* Waits longer +held$/)
  })

  it('runs every command of a trial under the scratch homes', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    const homes = new Set<string | undefined>()
    await lift.lift(['--try'], scratch, repo.registries, async (command, cwd, env) => {
      if (command[0] === 'mise') homes.add(env?.MISE_DATA_DIR)
      return repo.run(command, cwd, env)
    })
    expect([...homes]).toEqual([expect.stringMatching(/\/upstairs-lift-\w+\/homes\/mise-data$/)])
  })

  it('runs no trial where every lift is held', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    const names = ['jdx/mise-action', 'katex', 'typescript', 'serde', 'wasm-bindgen', 'rust']
    await Bun.write(join(scratch, lift.HOLDS), names.map(name => `"${name}" = "Waits"\n`).join(''))
    expect((await repo.lift('--try')).split('\n')[0]).not.toContain('TRIAL')
    expect(repo.calls).toEqual([])
  })

  it('copies the ignored catalog into the tree each trial runs in', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    const found = new Set<boolean>()
    await Bun.write(join(scratch, 'docs/public/catalog.bin'), 'catalog')
    const run: lift.Run = async (command, cwd, env) => {
      if (command[0] === 'mise') found.add(await Bun.file(join(cwd, 'docs/public/catalog.bin')).exists())
      return repo.run(command, cwd, env)
    }
    await lift.lift(['--try'], scratch, repo.registries, run)
    expect([...found]).toEqual([true])
  })

  it.for([
    { args: ['--hold', 'rust'], message: '--hold rust takes a reason after the pin' },
    { args: ['--hold', 'rustc', 'Waits'], message: '--hold rustc names no pin' }
  ])('refuses a hold with $message, recording nothing', async ({ args, message }, { expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    await expect(repo.lift(...args)).rejects.toThrow(message)
    expect(await Bun.file(join(scratch, lift.HOLDS)).exists()).toBe(false)
  })

  it('tries the lifts together, then each alone where that fails, naming its failures', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch, FAILING)
    const table = await repo.lift('--try')
    expect(columnOf(table, -1)).toEqual([
      'TRIAL',
      'passes',
      'passes',
      'fails site:check',
      'fails crate:test',
      'passes',
      'passes',
      'passes'
    ])
    expect(repo.calls.filter(call => call[1] === 'lock')).toHaveLength(7)
    expect((await repo.git('worktree', 'list')).trim().split('\n')).toHaveLength(1)
    expect(await repo.read('.mise/config.toml')).toBe(SEEDED['.mise/config.toml'])
  })

  it('runs one trial where the lifts pass together, each step and check in order', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    expect(columnOf(await repo.lift('--try'), -1)).toEqual(['TRIAL', ...Array(7).fill('passes')])
    expect(repo.calls).toEqual([
      ['mise', 'lock'],
      ['mise', 'install'],
      ['mise', 'run', 'lock:sync'],
      ...lift.CHECKS.map(check => ['mise', 'run', check])
    ])
  })

  it('names the step resolving the lockfiles that fails and runs no check after it', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch, { install: ['1.100.0'] })
    expect((await repo.lift('--try')).split('\n').at(-1)).toMatch(/rust .* fails install$/)
    expect(repo.calls.at(-1)).toEqual(['mise', 'install'])
  })

  it('writes the passing lifts onto the branch, leaving each failing pin as it stands', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch, FAILING)
    await repo.lift('--write')
    expect(await repo.git('diff')).toContain(`jdx/mise-action@${LIFTED}`)
    expect(await repo.read('.github/workflows/ci.yml')).not.toContain(MISE)
    expect(await repo.read('.github/actions/provision/action.yml')).not.toContain(MISE)
    expect(await repo.read('.mise/config.toml')).toBe(
      SEEDED['.mise/config.toml'].replace('"0.2.130"', '"0.2.131"').replace('"1.99.1"', '"1.100.0"')
    )
    expect(await repo.read('rust/Cargo.toml')).toBe(SEEDED['rust/Cargo.toml'].replace('=0.2.130', '=0.2.131'))
    expect(JSON.parse(await repo.read('package.json'))).toEqual({
      dependencies: { katex: '0.19.2', vitepress: '2.0.0-alpha.21' },
      devDependencies: { typescript: '6.0.3' },
      overrides: { katex: '0.19.2' }
    })
  })

  it('writes every lift passing together except a held one and its linked pin', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    await repo.lift('--write', '--hold', 'github:wasm-bindgen/wasm-bindgen', 'Waits')
    expect(await repo.read('rust/Cargo.toml')).toBe(SEEDED['rust/Cargo.toml'].replace('=1.0.229', '=1.0.230'))
    expect(await repo.read('.mise/config.toml')).toBe(SEEDED['.mise/config.toml'].replace('"1.99.1"', '"1.100.0"'))
  })

  it('writes the pin of an action named by a path inside its repository', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    const workflow = '.github/workflows/scan.yml'
    await repo.commit({
      [workflow]: `jobs:\n  scan:\n    steps:\n      - uses : github/codeql-action/init@${CODEQL} # v5.2.7\n`
    })
    expect((await repo.lift()).split('\n')[1]).toMatch(/^actions +github\/codeql-action /)
    await repo.lift('--write')
    expect(await repo.read(workflow)).toContain(`github/codeql-action/init@${LIFTED}`)
  })

  it('names an action pinned with no version comment by its short commit', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    await repo.commit({
      '.github/workflows/ci.yml': `jobs:\n  scan:\n    steps:\n      - uses : actions/checkout@${CHECKOUT}\n`
    })
    const action = async () => ({ tag: 'v7.0.2', sha: LIFTED })
    const table = await lift.lift([], scratch, { ...repo.registries, action }, repo.run)
    expect(
      table
        .split('\n')
        .filter(row => row.includes('actions/checkout'))
        .map(row => row.split(/\s{2,}/))
    ).toEqual([['actions', 'actions/checkout', CHECKOUT.slice(0, 7), 'v7.0.2']])
  })

  it('checks the entire patch before applying it and preserves modes and local holds', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    await repo.git('update-index', '--chmod=+x', 'package.json')
    await repo.git('-c', 'user.email=lift@upstairs.fyi', '-c', 'user.name=lift', 'commit', '-qm', 'mode')
    await repo.git('checkout-index', '-f', 'package.json')
    await Bun.write(join(scratch, lift.HOLDS), 'rust = "keep"\n')
    const commands: string[][] = []
    await lift.lift(['--write'], scratch, repo.registries, async (command, cwd, env) => {
      if (command[1] === 'apply') commands.push(command)
      return repo.run(command, cwd, env)
    })
    expect(commands.map(args => args.includes('--check'))).toEqual([true, false])
    expect(await repo.git('diff', '--summary')).toBe('')
    expect(await repo.read(lift.HOLDS)).toBe('rust = "keep"\n')
    expect(await repo.read('package.json')).toContain('7.0.2')
  })

  it('rejects a late conflict without writing any other file', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    const run: lift.Run = async (command, cwd, env) => {
      if (command.at(-1) === 'crate:test') await Bun.write(join(scratch, 'package.json'), 'concurrent change')
      return repo.run(command, cwd, env)
    }
    await expect(lift.lift(['--write', '--hold', 'rust', 'Waits'], scratch, repo.registries, run)).rejects.toThrow(
      /apply/
    )
    expect(await Bun.file(join(scratch, lift.HOLDS)).exists()).toBe(false)
    expect(await repo.read('package.json')).toBe('concurrent change')
    expect(await repo.git('diff', '--name-only')).toBe('package.json\n')
  })

  it('leaves a hold made during verification in place and rejects the lift', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    const run: lift.Run = async (command, cwd, env) => {
      if (command.at(-1) === 'crate:test') await Bun.write(join(scratch, lift.HOLDS), 'rust = "keep"\n')
      return repo.run(command, cwd, env)
    }
    await expect(lift.lift(['--write'], scratch, repo.registries, run)).rejects.toThrow(/checkout changed/)
    expect(await repo.read(lift.HOLDS)).toBe('rust = "keep"\n')
    expect(await repo.git('diff')).toBe('')
  })

  it('refuses a lockfile mode change during preparation', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    await repo.commit({ 'bun.lock': 'locked\n' })
    const run: lift.Run = async (command, cwd, env) => {
      if (command.at(-1) === 'lock:sync') await $`chmod +x bun.lock`.cwd(cwd)
      return repo.run(command, cwd, env)
    }
    await expect(lift.lift(['--write'], scratch, repo.registries, run)).rejects.toThrow(/file modes/)
    expect(await repo.git('diff')).toBe('')
  })

  it('refuses an unrelated change made by a check in the trial', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch)
    const run: lift.Run = async (command, cwd, env) => {
      if (command.at(-1) === 'crate:test') await Bun.write(join(cwd, 'package.json'), 'unverified')
      return repo.run(command, cwd, env)
    }
    await expect(lift.lift(['--write'], scratch, repo.registries, run)).rejects.toThrow(/trial changed/)
    expect(await repo.git('diff')).toBe('')
  })

  it('writes nothing where the lifts passing alone fail together, naming the check', async ({ expect, scratch }) => {
    const repo = await Repo.seeded(scratch, { 'lock:check': ['0.19.2', '1.100.0'] })
    const table = await repo.lift('--write')
    expect(columnOf(table, -1)).toEqual(['TRIAL', ...Array(7).fill('fails lock:check together')])
    expect(await repo.git('status', '--porcelain')).toBe('')
  })
})

describe('Bench', () => {
  test('drops every variable a mise run set and points each tool home into the scratch folder', () => {
    vi.stubEnv('MISE_PROJECT_ROOT', '/elsewhere')
    vi.stubEnv('__MISE_DIFF', 'diff')
    const env = new lift.Bench('/repository', '/scratch').env
    expect(Object.keys(env).filter(key => key.includes('MISE_') && !key.endsWith('_DIR'))).toEqual([
      'MISE_TRUSTED_CONFIG_PATHS'
    ])
    expect(env).toMatchObject({
      CARGO_HOME: '/scratch/homes/cargo',
      MISE_CACHE_DIR: '/scratch/homes/mise-cache',
      MISE_CONFIG_DIR: '/scratch/homes/mise-config',
      MISE_DATA_DIR: '/scratch/homes/mise-data',
      MISE_STATE_DIR: '/scratch/homes/mise-state',
      MISE_TRUSTED_CONFIG_PATHS: '/scratch',
      RUSTUP_HOME: '/scratch/homes/rustup'
    })
  })
})

describe('LiveRegistries', () => {
  const NOW = '2026-12-01T00:00:00Z'
  const answered = (...bodies: string[]) => {
    const fetch = vi.fn()
    for (const body of bodies) fetch.mockResolvedValueOnce(new Response(body))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  const indexed = (releases: { pubtime: string; vers: string; yanked: boolean }[]) =>
    answered(releases.map(release => JSON.stringify(release)).join('\n'))

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test.each([
    ['a', '1/a'],
    ['ab', '2/ab'],
    ['abc', '3/a/abc'],
    ['Wasm-Bindgen', 'wa/sm/wasm-bindgen']
  ])('reads the newest stable unyanked release of %s from its index file', async (name, path) => {
    const fetch = indexed([
      { pubtime: '2026-11-01T00:00:00Z', vers: '0.2.130', yanked: false },
      { pubtime: '2026-11-02T00:00:00Z', vers: '0.2.132', yanked: true },
      { pubtime: '2026-11-03T00:00:00Z', vers: '0.2.131', yanked: false },
      { pubtime: '2026-11-04T00:00:00Z', vers: '0.3.0-rc.1', yanked: false }
    ])
    expect(await new lift.LiveRegistries('.').crate(name)).toEqual({ newest: '0.2.131', waiting: [] })
    expect(fetch).toHaveBeenCalledWith(`https://index.crates.io/${path}`)
  })

  test('takes a crate release published exactly one window ago', async () => {
    indexed([
      { pubtime: '2026-11-28T00:00:00Z', vers: '1.0.0', yanked: false },
      { pubtime: '2026-11-28T00:00:01Z', vers: '1.0.1', yanked: false }
    ])
    expect(await new lift.LiveRegistries('.').crate('sgp4')).toEqual({
      newest: '1.0.0',
      waiting: [{ clears: '2026-12-01T00:00:01.000Z', version: '1.0.1' }]
    })
  })

  test('holds back each crate release younger than the window, naming when it clears', async () => {
    indexed([
      { pubtime: '2026-11-20T00:00:00Z', vers: '1.0.0', yanked: false },
      { pubtime: '2026-11-29T00:00:01Z', vers: '1.0.1', yanked: false },
      { pubtime: '2026-11-30T12:00:00Z', vers: '1.0.2', yanked: false }
    ])
    expect(await new lift.LiveRegistries('.').crate('sgp4')).toEqual({
      newest: '1.0.0',
      waiting: [
        { clears: '2026-12-02T00:00:01.000Z', version: '1.0.1' },
        { clears: '2026-12-03T12:00:00.000Z', version: '1.0.2' }
      ]
    })
  })

  test('reads a package at its latest tag where that stands no further than the pin', async () => {
    const fetch = answered(JSON.stringify({ latest: '1.6.4' }))
    expect(await new lift.LiveRegistries('.').pack('vitepress', '1.6.4')).toEqual({ newest: '1.6.4', waiting: [] })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['the highest release the latest tag admits that is old enough, for a stable pin', '1.6.0', '1.6.2'],
    ['the highest such release of any kind, for a prerelease pin', '2.0.0-alpha.20', '2.0.0-alpha.21']
  ])('reads %s', async (_, current, newest) => {
    answered(
      JSON.stringify({ latest: '1.6.4', next: '2.0.0-alpha.22' }),
      JSON.stringify({
        time: {
          created: '2020-01-01T00:00:00Z',
          '1.6.2': '2026-11-10T00:00:00Z',
          '1.6.3': '2026-11-20T00:00:00Z',
          '1.6.4-rc.1': '2026-11-22T00:00:00Z',
          '1.6.4': '2026-11-30T00:00:00Z',
          '1.6.5': '2026-11-01T00:00:00Z',
          '2.0.0-alpha.21': '2026-11-25T00:00:00Z',
          '2.0.0-alpha.22': '2026-11-30T00:00:00Z',
          modified: '2026-11-30T00:00:00Z'
        },
        versions: Object.fromEntries(
          ['1.6.2', '1.6.4-rc.1', '1.6.4', '1.6.5', '2.0.0-alpha.21', '2.0.0-alpha.22'].map(version => [version, {}])
        )
      })
    )
    const { newest: read, waiting } = await new lift.LiveRegistries('.').pack('vitepress', current)
    expect(read).toBe(newest)
    expect(waiting.map(({ version }) => version)).toEqual(current.includes('-') ? ['2.0.0-alpha.22'] : ['1.6.4'])
  })

  test('fails by name on a crate with no stable unyanked release', async () => {
    indexed([
      { pubtime: '2026-11-01T00:00:00Z', vers: '0.3.0-rc.1', yanked: false },
      { pubtime: '2026-11-02T00:00:00Z', vers: '0.2.0', yanked: true }
    ])
    await expect(new lift.LiveRegistries('.').crate('sgp4')).rejects.toThrow('sgp4 has no stable release')
  })

  test('fails by the address and status a registry answers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 404 }))
    )
    await expect(new lift.LiveRegistries('.').pack('missing', '1.0.0')).rejects.toThrow(
      'https://registry.npmjs.org/-/package/missing/dist-tags answered 404'
    )
  })

  const ran =
    (exitCode: number, output: string): lift.Run =>
    async () => ({ exitCode, output })

  test('resolves the highest eligible GitHub release to a full commit', async () => {
    const stable = { published_at: '2026-11-28T00:00:00Z', tag_name: 'v1.9.0' }
    const releases = [
      { ...stable, tag_name: 'v1.11.0', prerelease: true },
      { ...stable, tag_name: 'v1.13.0', draft: true },
      { ...stable, tag_name: 'v1.14.0', published_at: '2026-11-28T00:00:01Z' },
      { ...stable, tag_name: 'v1.10.0' },
      stable
    ]
    const run = vi.fn<lift.Run>(async args => ({
      exitCode: 0,
      output: JSON.stringify(args[2].includes('releases') ? releases : { sha: LIFTED })
    }))
    const registries = new lift.LiveRegistries('.', run)
    expect(await registries.action('jdx/mise-action', 'v1.0.0')).toEqual({ tag: 'v1.10.0', sha: LIFTED })
    expect(run.mock.calls[1][0]).toEqual(['gh', 'api', 'repos/jdx/mise-action/commits/v1.10.0'])
    expect(await registries.action('jdx/mise-action', 'v2.0.0')).toBeUndefined()
  })

  test('rejects a short commit for an action', async () => {
    const run: lift.Run = async args => ({
      exitCode: 0,
      output: JSON.stringify(
        args[2].includes('releases') ? [{ published_at: '2026-11-01T00:00:00Z', tag_name: 'v2.0.0' }] : { sha: '1234' }
      )
    })
    await expect(new lift.LiveRegistries('.', run).action('actions/cache', 'v1.0.0')).rejects.toThrow('Invalid commit')
  })

  test('reads each tool mise outdated lists with its request and the release a bump writes', async () => {
    const registries = new lift.LiveRegistries(
      '.',
      ran(
        0,
        JSON.stringify({
          rust: { bump: '1.100.1', requested: '1.100.0' },
          zizmor: { bump: null, requested: '1.33.1' }
        })
      )
    )
    expect(await registries.tools()).toEqual(
      new Map([
        ['rust', { current: '1.100.0', newest: '1.100.1' }],
        ['zizmor', { current: '1.33.1', newest: '1.33.1' }]
      ])
    )
    await expect(new lift.LiveRegistries('.', ran(1, 'HTTP 404')).tools()).rejects.toThrow('failed with HTTP 404')
  })
})

describe('the window', () => {
  const read = async <T>(path: string) => Bun.TOML.parse(await Bun.file(join(ROOT, path)).text()) as T

  test('sets the window in bunfig.toml, for Cargo, and for mise to the span lift uses', async () => {
    const { install } = await read<{ install: { minimumReleaseAge: number } }>('bunfig.toml')
    const { env, settings } = await read<Record<string, Record<string, string>>>('.mise/config.toml')
    expect(install.minimumReleaseAge).toBe(lift.WINDOW)
    expect(env.CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE).toBe(`${lift.WINDOW / 86_400} days`)
    expect(settings.minimum_release_age).toBe(`${lift.WINDOW / 86_400}d`)
  })

  test('comments the version of every action pinned by commit', async () => {
    const pinned: string[] = []
    for (const path of globSync(['.github/workflows/*.yml', '.github/actions/*/action.yml'], { cwd: ROOT })) {
      const lines = (await Bun.file(join(ROOT, path)).text()).split('\n')
      const bare = lines.filter(line => /@[0-9a-f]{40}(?! +# v?\d)/.test(line))
      pinned.push(...bare.map(line => `${path}: ${line.trim()}`))
    }
    expect(pinned).toEqual([])
  })
})

describe('editing one TOML pin', () => {
  it.for([
    ['"github:example/tool=foo"', 'github:example/tool=foo'],
    ["'one.two'", 'one.two'],
    ['one . "two"', 'one.two'],
    ['"one.two" . version', 'one.two'],
    ["one.'two'.version", 'one.two']
  ] as const)('moves the version at %s', async ([spelling, key], { scratch }) => {
    const path = join(scratch, 'pins.toml')
    const text = `other = "1.0"\r\n  ${spelling} = '1.0' # "1.0"\r\n`
    await Bun.write(path, text)
    await lift.editLine(path, key, '1.0', '2.0')
    expect(await Bun.file(path).text()).toBe(text.replace("'1.0'", "'2.0'"))
  })

  it('edits only the version of an inline table', async ({ scratch }) => {
    const path = join(scratch, 'pins.toml')
    const text = 'one = { profile = "1.0", version = "1.0" } # "1.0"'
    await Bun.write(path, text)
    await lift.editLine(path, 'one', '1.0', '2.0')
    expect(await Bun.file(path).text()).toBe(text.replace('version = "1.0"', 'version = "2.0"'))
  })

  it.for([
    ['missing', '# one = "1.0"\nother = "1.0"'],
    ['ambiguous', '[a]\none = "1.0"\n[b]\n"one" = "1.1"'],
    ['wrong version', 'one = "1.1" # "1.0"']
  ])('names a key before writing on %s', async ([, text], { scratch }) => {
    const path = join(scratch, 'pins.toml')
    await Bun.write(path, text)
    await expect(lift.editLine(path, 'one', '1.0', '2.0')).rejects.toThrow(/one/)
    expect(await Bun.file(path).text()).toBe(text)
  })
})
