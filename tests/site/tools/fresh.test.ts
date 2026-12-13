import { chmod, cp, mkdir }        from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'

import { $ }        from 'bun'
import { describe } from 'vitest'

import { ROOT }            from '../common/reads.ts'
import { it as scratched } from '../common/scratch.ts'
import { callsIn }         from '../common/tasks.ts'

const MISE = Bun.which('mise')!

const CHECKED = ['crate:affected', 'lock:mise', 'site:affected', 'site:lint', 'site:typecheck']
const SKIP    = 'sources up-to-date, skipping'

const SKIPPING = [
  'catalog:bundle', 'crate:lint', 'crate:notices', 'crate:test', 'lock:check', 'lock:mise', 'repo:audit',
  'site:check', 'site:coverage', 'site:cruft', 'site:lint', 'site:links', 'site:reel', 'site:test',
  'site:typecheck'
]
const UNSKIPPING = [
  'catalog:fetch', 'catalog:login', 'catalog:mint', 'catalog:run', 'crate:affected', 'lock:audit',
  'lock:lift', 'lock:sync', 'repo:labels', 'repo:lint', 'repo:rulesets', 'site:affected', 'site:press'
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
      '-c', 'user.email=fresh@upstairs.fyi', '-c', 'user.name=fresh', 'commit', '-m', 'change', '-q', ...flags
    )
  }

  git(...args: string[]): Promise<string> {
    return $`git ${args}`.cwd(this.root).env(this.env()).quiet().text()
  }

  /**
   * Runs `site:check` and returns its exit status and what it printed.
   */
  async check(fail = 0): Promise<{ code: number, out: string }> {
    await this.write('calls', '')
    const run = await $`${MISE} run site:check`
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
   * Moves `origin/main` to a new commit that leaves every file as it was.
   */
  async advance(): Promise<void> {
    await this.commit('--allow-empty')
    await this.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  }

  write(path: string, text: string): Promise<number> {
    return Bun.write(join(this.root, path), text)
  }

  private env() {
    return {
      CALLS                     : join(this.root, 'calls'),
      GIT_CONFIG_NOSYSTEM       : '1',
      HOME                      : this.root,
      MISE_TRUSTED_CONFIG_PATHS : this.root,
      PATH                      : process.env.PATH ?? ''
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
    const first  = await project.check()
    const second = await project.check()
    expect([first.code, await project.checked(), second.code, second.out.includes(SKIP)])
      .toEqual([0, [], 0, true])
    expect(first.out.includes(SKIP)).toBe(false)
  })

  it.for(['docs/index.md', 'rust/src/lib.rs', 'tests/site/a.test.ts', 'docs/new.md'])(
    'runs every task again once %s changes',
    async (path, { expect, project }) => {
      await project.check()
      await project.write(path, 'edited\n')
      expect((await project.check()).code).toBe(0)
      expect(await project.checked()).toEqual(CHECKED)
    })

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
    })

  it('skips a second run where origin/main names no commit', async ({ expect, project }) => {
    await project.git('update-ref', '-d', 'refs/remotes/origin/main')
    const first  = await project.check()
    const second = await project.check()
    expect([first.code, second.code, await project.checked(), second.out.includes(SKIP)])
      .toEqual([0, 0, [], true])
  })

  it('runs again after a failed run, which leaves no record of a pass', async ({ expect, project }) => {
    expect((await project.check(1)).code).not.toBe(0)
    expect((await project.check(1)).code).not.toBe(0)
    expect(await project.checked()).not.toEqual([])
  })
})

type Listed = { depends: string[], dir: string, name: string, sources: string[] }

const named = async (...names: string[]): Promise<Listed[]> => {
  const tasks: Listed[] = JSON.parse(
    await $`${MISE} tasks ls --hidden --json`.cwd(ROOT).env({ ...process.env, MISE_TRUSTED_CONFIG_PATHS: ROOT }).quiet().text()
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
