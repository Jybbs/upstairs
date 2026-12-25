import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { $ } from 'bun'
import { describe, expect, it } from 'vitest'

import * as changes from '../../../docs/.vitepress/tools/changes.ts'
import { stubbed } from '../common/github.ts'
import { ROOT } from '../common/reads.ts'
import { scratchOf } from '../common/scratch.ts'

const PATTERNS = changes.patternsOf(
  readFileSync(new URL('../../../.github/workflows/deploy.yml', import.meta.url), { encoding: 'utf8' })
)

describe('patternsOf', () => {
  it('reads the paths a push to main deploys on', () =>
    expect(PATTERNS).toEqual(expect.arrayContaining(['.mise/**', 'docs/**', 'package.json'])))
})

describe('touches', () => {
  it.each([
    '.github/actions/provision/action.yml',
    '.github/scripts/summaries/deploy.md',
    '.github/workflows/deploy.yml',
    '.mise/tasks/gha/site',
    'bun.lock',
    'bunfig.toml',
    'docs/.vitepress/config.ts',
    'docs/index.md',
    'package.json',
    'rust/.cargo/deny.toml',
    'tests/site/reads.test.ts'
  ])('calls the deploy for a change to %s', filename => expect(changes.touches([{ filename }], PATTERNS)).toBe(true))

  it.each([
    '.github/CONTRIBUTING.md',
    '.github/README.md',
    '.github/scripts/summaries/ci.md',
    '.github/workflows/ci.yml',
    'LICENSE',
    'vendor/package.json'
  ])('leaves the deploy out for a change to %s alone', filename =>
    expect(changes.touches([{ filename }], PATTERNS)).toBe(false)
  )

  it.each([
    ['one of several files matching', [{ filename: 'LICENSE' }, { filename: 'docs/index.md' }], true],
    ['a file renamed out of a listed path', [{ filename: 'a.md', previous_filename: 'docs/a.md' }], true],
    ['no file at all', [], false],
    ['a list as long as GitHub will give', Array(3000).fill({ filename: 'LICENSE' }), true]
  ])('reads %s', (_, files, touched) => expect(changes.touches(files, PATTERNS)).toBe(touched))
})

describe('changes.ts', () => {
  it.each([
    ['docs/a.md', true],
    ['LICENSE', false]
  ])('writes for a pull request changing %s alone the step output deploy=%s', async (filename, deploy) => {
    const output = join(await scratchOf('changes-'), 'output')
    await stubbed(`echo '${JSON.stringify([[{ filename }]])}'`)
    await $`${process.execPath} docs/.vitepress/tools/changes.ts`
      .cwd(ROOT)
      .env({ ...process.env, GITHUB_OUTPUT: output })
      .quiet()
    expect(await Bun.file(output).text()).toBe(`deploy=${deploy}\n`)
  })
})
