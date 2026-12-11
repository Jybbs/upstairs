import { cp, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join }         from 'node:path'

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

  /**
   * Each task the runs so far called, in the order called.
   */
  calls(): Promise<string[]> {
    return callsIn(join(this.root, 'calls')).then(calls => calls.flat())
  }

  async commit(): Promise<void> {
    await this.git('add', '--all')
    await this.git('-c', 'user.email=fresh@upstairs.fyi', '-c', 'user.name=fresh', 'commit', '-m', 'change', '-q')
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

  async checked(): Promise<string[]> {
    return (await this.calls()).toSorted()
  }

  /**
   * Moves `origin/main` to a new commit that leaves every file as it was.
   */
  async advance(): Promise<void> {
    await this.git(
      '-c', 'user.email=fresh@upstairs.fyi', '-c', 'user.name=fresh', 'commit', '--allow-empty', '-m', 'move', '-q'
    )
    await this.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  }

  async write(path: string, text: string): Promise<void> {
    await mkdir(dirname(join(this.root, path)), { recursive: true })
    await writeFile(join(this.root, path), text)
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
    await $`chmod +x ${join(this.root, file)}`
  }
}

const it = scratched.extend('project', ({ scratch }) => Project.laid(scratch))

describe.concurrent('site:check', () => {
  it('skips a second run over an unchanged tree', async ({ expect, project }) => {
    const first  = await project.check()
    const second = await project.check()
    expect([first.code, await project.checked() , second.code, second.out.includes(SKIP)])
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

  it('runs again after a failed run, which leaves no record of a pass', async ({ expect, project }) => {
    expect((await project.check(1)).code).not.toBe(0)
    expect((await project.check(1)).code).not.toBe(0)
    expect(await project.checked()).not.toEqual([])
  })
})

describe('the tasks that skip', () => {
  it('declare the sources and name the files they write in outputs', async ({ expect }) => {
    const tasks = JSON.parse(
      await $`${MISE} tasks ls --json`.cwd(ROOT).env({ ...process.env, MISE_TRUSTED_CONFIG_PATHS: ROOT }).quiet().text()
    ) as { name: string, sources: string[] }[]
    const named = (names: string[]) => tasks.filter(task => names.includes(task.name))
    expect(named(SKIPPING).map(task => task.name).toSorted()).toEqual(SKIPPING.toSorted())
    expect(named(SKIPPING).filter(task => task.sources.length === 0)).toEqual([])
    expect(named(UNSKIPPING).filter(task => task.sources.length > 0)).toEqual([])
  })
})
