import { chmod, cp, mkdir, rename } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'

import { $ } from 'bun'
import { describe } from 'vitest'

import { ROOT } from '../common/reads.ts'
import { it as scratched } from '../common/scratch.ts'
import { callsIn, runTask } from '../common/tasks.ts'

const MISE = Bun.which('mise')!

const CHECKED = ['crate:affected', 'lock:mise', 'site:affected', 'site:lint', 'site:typecheck']
const SKIP = 'sources up-to-date, skipping'
const SUITE =
  '#!/usr/bin/env bash\n#MISE sources = ["docs/**"]\nmkdir -p .cache/coverage\n' +
  'echo site:test >> "$CALLS"\necho ::error::fell\n'

const SKIPPING = [
  'catalog:bundle',
  'crate:lint',
  'crate:notices',
  'crate:test',
  'lock:check',
  'lock:mise',
  'repo:audit',
  'site:check',
  'site:coverage',
  'site:cruft',
  'site:lint',
  'site:links',
  'site:reel',
  'site:test',
  'site:typecheck'
]
const UNSKIPPING = [
  'catalog:fetch',
  'catalog:login',
  'catalog:mint',
  'catalog:run',
  'crate:affected',
  'lock:audit',
  'lock:lift',
  'lock:sync',
  'repo:labels',
  'repo:lint',
  'repo:release',
  'repo:rulesets',
  'site:affected',
  'site:press'
]

/**
 * A repository in a scratch folder holding the `site:check` and `repo:base`
 * task files, a stand-in for each task `site:check` runs, and `origin/main`
 * at its first commit, where mise runs under a home folder of its own.
 */
class Project {
  private constructor(private readonly root: string) {}

  static async laid(root: string): Promise<Project> {
    const project = new Project(root)
    await Promise.all([
      ...CHECKED.map(task => project.stand(task)),
      ...['repo/base', 'site/check'].map(async task => {
        await mkdir(join(root, '.mise/tasks', dirname(task)), { recursive: true })
        await cp(join(ROOT, '.mise/tasks', task), join(root, '.mise/tasks', task))
      }),
      project.write('.mise/config.toml', '[settings.task]\nsource_freshness_hash_contents = true\n'),
      project.write('.gitignore', '.cache/\n'),
      project.write('docs/index.md', 'home\n'),
      project.write('rust/src/lib.rs', 'lib\n'),
      project.write('tests/site/a.test.ts', 'test\n')
    ])
    await project.git('init', '--initial-branch=main', '--quiet')
    await project.commit()
    await project.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    return project
  }

  async commit(...flags: string[]): Promise<void> {
    await this.git('add', '--all')
    await this.git(
      '-c',
      'user.email=fresh@upstairs.fyi',
      '-c',
      'user.name=fresh',
      'commit',
      '-m',
      'change',
      '-q',
      ...flags
    )
  }

  git(...args: string[]): Promise<string> {
    return $`git ${args}`.cwd(this.root).env(this.env()).quiet().text()
  }

  /**
   * Runs `site:check`, or `mise run` with the `args` given, and returns its
   * exit status and what it printed.
   */
  async check(fail = 0, ...args: string[]): Promise<{ code: number; out: string }> {
    await this.write('calls', '')
    const run = await $`${MISE} run ${args.length ? args : 'site:check'}`
      .cwd(this.root)
      .env({ ...this.env(), FAIL: String(fail) })
      .nothrow()
      .quiet()
    return { code: run.exitCode, out: run.stdout.toString() + run.stderr.toString() }
  }

  /**
   * Each task the last run called, sorted.
   */
  async checked(): Promise<string[]> {
    return (await callsIn(join(this.root, 'calls'))).flat().toSorted()
  }

  /**
   * Moves `origin/main` to a new commit on top of `HEAD` that leaves every file
   * as it was, leaving `HEAD` where it stands.
   */
  async advance(): Promise<void> {
    const tree = (await this.git('rev-parse', 'HEAD^{tree}')).trim()
    const main = await this.git(
      '-c',
      'user.email=fresh@upstairs.fyi',
      '-c',
      'user.name=fresh',
      'commit-tree',
      tree,
      '-p',
      'HEAD',
      '-m',
      'main'
    )
    await this.git('update-ref', 'refs/remotes/origin/main', main.trim())
  }

  /**
   * Stands in for what `site:coverage` runs, and copies its task file.
   */
  async coverable(): Promise<void> {
    await Promise.all([
      this.stand('crate:compile'),
      this.stand('site:install'),
      mkdir(join(this.root, '.mise/tasks/site'), { recursive: true })
    ])
    await cp(join(ROOT, '.mise/tasks/site/coverage'), join(this.root, '.mise/tasks/site/coverage'))
    await this.write('.mise/tasks/site/test', SUITE)
    await chmod(join(this.root, '.mise/tasks/site/test'), 0o755)
  }

  gone(path: string): Promise<void> {
    return rename(join(this.root, path), join(this.root, `${path}.gone`))
  }

  write(path: string, text: string): Promise<number> {
    return Bun.write(join(this.root, path), text)
  }

  private env() {
    return {
      CALLS: join(this.root, 'calls'),
      GIT_CONFIG_NOSYSTEM: '1',
      HOME: this.root,
      MISE_TRUSTED_CONFIG_PATHS: this.root,
      PATH: process.env.PATH ?? ''
    }
  }

  private async stand(task: string): Promise<void> {
    const file = join('.mise/tasks', task.replace(':', '/'))
    await this.write(file, `#!/usr/bin/env bash\necho ${task} >> "$CALLS"\nexit "$FAIL"\n`)
    await chmod(join(this.root, file), 0o755)
  }
}

const it = scratched.extend('project', ({ scratch }) => Project.laid(scratch))

describe.concurrent('site:check', () => {
  it('skips a second run over an unchanged tree', async ({ expect, project }) => {
    const first = await project.check()
    const second = await project.check()
    expect([first.code, await project.checked(), second.code, second.out.includes(SKIP)]).toEqual([0, [], 0, true])
    expect(first.out.includes(SKIP)).toBe(false)
  })

  it.for(['docs/index.md', 'rust/src/lib.rs', 'tests/site/a.test.ts', 'docs/new.md'])(
    'runs every task again once %s changes',
    async (path, { expect, project }) => {
      await project.check()
      await project.write(path, 'edited\n')
      expect((await project.check()).code).toBe(0)
      expect(await project.checked()).toEqual(CHECKED)
    }
  )

  it('runs every task again once origin/main names another commit', async ({ expect, project }) => {
    await project.check()
    await project.advance()
    await project.check()
    expect(await project.checked()).toEqual(CHECKED)
  })

  it.for(['.cache/other', 'docs/.vitepress/dist/index.html', 'docs/.vitepress/cache/entry'])(
    'skips the run after %s changes',
    async (path, { expect, project }) => {
      await project.check()
      await project.write(path, 'edited\n')
      expect((await project.check()).out).toContain(SKIP)
      expect(await project.checked()).toEqual([])
    }
  )

  it('skips a second run where origin/main names no commit', async ({ expect, project }) => {
    await project.git('update-ref', '-d', 'refs/remotes/origin/main')
    const first = await project.check()
    const second = await project.check()
    expect([first.code, second.code, await project.checked(), second.out.includes(SKIP)]).toEqual([0, 0, [], true])
  })

  it('runs again after a failed run, which leaves no record of a pass', async ({ expect, project }) => {
    expect((await project.check(1)).code).not.toBe(0)
    expect((await project.check(1)).code).not.toBe(0)
    expect(await project.checked()).not.toEqual([])
  })
})

type Listed = { depends: string[]; dir: string; name: string; sources: string[] }

const named = async (...names: string[]): Promise<Listed[]> => {
  const tasks: Listed[] = JSON.parse(
    await $`${MISE} tasks ls --hidden --json`
      .cwd(ROOT)
      .env({ ...process.env, MISE_TRUSTED_CONFIG_PATHS: ROOT })
      .quiet()
      .text()
  )
  return tasks.filter(task => names.includes(task.name))
}

describe('the tasks that skip', () => {
  it('each declare sources, while the tasks that never skip declare none', async ({ expect }) => {
    const skipping = await named(...SKIPPING)
    expect(skipping.map(task => task.name).toSorted()).toEqual(SKIPPING.toSorted())
    expect(skipping.filter(task => task.sources.length === 0)).toEqual([])
    expect((await named(...UNSKIPPING)).filter(task => task.sources.length > 0)).toEqual([])
  })

  it.for<[string, string[]]>([
    ['site:check', ['.cache/base/origin-main', '.github/**', 'tests/**']],
    ['site:coverage', ['.cache/base/origin-main', '.github/**', 'tests/site/**']],
    ['site:test', ['.cache/base/origin-main', '.github/**', 'tests/site/**']]
  ])('%s lists %j among its sources', async ([name, globs], { expect }) => {
    const [task] = await named(name)
    expect(task.sources.map(glob => relative(ROOT, join(task.dir, glob)))).toEqual(expect.arrayContaining(globs))
  })

  it.for(['site:affected', 'site:check', 'site:coverage', 'site:test'])(
    '%s runs repo:base first',
    async (name, { expect }) => expect((await named(name))[0].depends).toContain('repo:base')
  )
})

describe.concurrent('site:coverage', () => {
  it.for<[string, string[]]>([
    ['beside another task', ['--continue-on-error', 'site:coverage', ':::', 'site:typecheck']],
    ['alone', ['site:coverage']]
  ])('prints an annotation at the start of its line when run %s', async ([, args], { expect, project }) => {
    await project.coverable()
    const { out } = await project.check(0, ...args)
    expect(out.split('\n').filter(line => line.includes('::error'))).toEqual(['::error::fell'])
  })

  it('skips while .cache/coverage stands and runs the suite again once it is gone', async ({ expect, project }) => {
    await project.coverable()
    await project.check(0, 'site:coverage')
    const kept = await project.check(0, 'site:coverage')
    const keptCalls = await project.checked()
    await project.gone('.cache/coverage')
    await project.check(0, 'site:coverage')
    expect([
      kept.out.includes(SKIP),
      keptCalls.includes('site:test'),
      (await project.checked()).includes('site:test')
    ]).toEqual([true, false, true])
  })
})

describe.concurrent('the lints', () => {
  it.for([
    '#[ignore]',
    '#[r#ignore]',
    '#[ignore = "reason"]',
    '#[cfg_attr(unix,\n ignore)]',
    '#[cfg_attr /* rationale */ (test, ignore)]',
    '#[r#cfg_attr(test, r#ignore)]',
    '#[cfg_attr(unix, cfg_attr(debug_assertions, ignore))]'
  ])('crate:lint rejects %s before Clippy or rustfmt', async (attribute, { expect, scratch }) => {
    await Promise.all([
      Bun.write(join(scratch, 'rust/src/lib.rs'), ''),
      Bun.write(join(scratch, 'tests/rust/answers/main.rs'), `#[test]\n${attribute}\nfn a() {}\n`)
    ])
    const run = await runTask('crate/lint', scratch, { STAND_IN_CALLS: join(scratch, 'calls') })
    expect([run.code, run.calls]).toEqual([1, []])
  })

  it('crate:lint rejects an ignored test inside a macro', async ({ expect, scratch }) => {
    await Promise.all([
      Bun.write(join(scratch, 'rust/src/lib.rs'), ''),
      Bun.write(
        join(scratch, 'tests/rust/answers/main.rs'),
        'macro_rules! a { ($n:ident) => { #[test] #[ignore] fn $n() {} } }\n'
      )
    ])
    const run = await runTask('crate/lint', scratch, { STAND_IN_CALLS: join(scratch, 'calls') })
    expect([run.code, run.calls]).toEqual([1, []])
  })

  it('crate:lint accepts ignore examples in documentation and strings', async ({ expect, scratch }) => {
    await Promise.all([
      Bun.write(join(scratch, 'rust/src/lib.rs'), '//! #[ignore]'),
      Bun.write(join(scratch, 'tests/rust/answers/main.rs'), 'const TEXT: &str = "#[cfg_attr(unix, ignore)]";')
    ])
    const run = await runTask('crate/lint', scratch, { STAND_IN_CALLS: join(scratch, 'calls') })
    expect(run.code).toBe(0)
  })

  it.for<[string, string]>([
    ['ts', 'it.skipIf(true)'],
    ['ts', 'it.runIf (flag)'],
    ['ts', 'skip()'],
    ['ts', 'context.skip("reason")'],
    ['ts', 'context?.skip?.("reason")'],
    ['ts', 'context["skip"]("reason")'],
    ['ts', 'test("explicit", { skip: true }, () => {})'],
    ['ts', 'it("conditional", { "skip": flag }, fn)'],
    ['ts', 'it.each([1])("conditional", { skip }, fn)'],
    ['ts', 'it.skip.each([1])("table", fn)'],
    ['ts', 'describe.concurrent.skip.for([1])("table", fn)'],
    ['ts', 'const run = flag ? it : it.skip'],
    ['ts', ';(flag ? test.skip : test)("chosen", fn)'],
    ['tsx', 'describe.skip("group", () => {})']
  ])('site:lint rejects a skip in %s code with %s', async ([extension, source], { expect, scratch }) => {
    await Bun.write(join(scratch, `tests/site/case.test.${extension}`), source)
    const run = await runTask('site/lint', scratch, { STAND_IN_CALLS: join(scratch, 'calls') })
    expect([run.code, run.calls]).toEqual([1, []])
  })

  it('site:lint accepts examples and enabled tests before the Vitest plugin runs', async ({ expect, scratch }) => {
    await Bun.write(
      join(scratch, 'tests/site/case.test.ts'),
      '// it.skipIf(true)\nconst text = "skip()"\ntest("enabled", { skip: false }, fn)\nquery({ skip: true })'
    )
    const [call] = (await runTask('site/lint', scratch, { STAND_IN_CALLS: join(scratch, 'calls') })).calls
    expect([call.join(' ').includes('--deny vitest/no-disabled-tests'), call.includes('--vitest-plugin')]).toEqual([
      true,
      true
    ])
  })
})
