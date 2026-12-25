import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { $ } from 'bun'
import { expect } from 'vitest'

import { ROOT } from './common/reads.ts'
import { it } from './common/scratch.ts'

const CONFIG = join(ROOT, 'tests/site/vitest.config.ts')

it('logs and annotates a failing test on GitHub Actions and writes no run summary', async ({ scratch }) => {
  const failing = join(scratch, 'failing.test.ts')
  const summary = join(scratch, 'summary.md')
  await writeFile(failing, "import { it } from 'vitest'\n\nit('falls', () => {\n  throw new Error('fell')\n})\n")
  const ran = await $`bun run --no-orphans --bun vitest run --config ${CONFIG} --dir ${scratch}`
    .env({ ...process.env, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary })
    .nothrow()
    .quiet()
  expect(ran.exitCode).toBe(1)
  expect(ran.stderr.toString()).toContain(' FAIL ')
  expect(ran.stdout.toString()).toMatch(/^::error file=\S*failing\.test\.ts,title=.* > falls,line=4,/m)
  expect(existsSync(summary)).toBe(false)
})
