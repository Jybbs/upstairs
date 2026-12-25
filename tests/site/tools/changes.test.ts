import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import * as changes from '../../../docs/.vitepress/tools/changes.ts'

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
