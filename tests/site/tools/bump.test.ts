import { dirname, join } from 'node:path'

import { describe } from 'vitest'

import { ROOT } from '../common/reads.ts'
import { it } from '../common/scratch.ts'
import { type Env, runTask } from '../common/tasks.ts'

/**
 * Runs `repo:bump` from `dir` with each flag in `flags` set as mise's usage
 * sets a passed flag, and with `env` laid over them.
 */
const run = (dir: string, flags: string[], env: Partial<Env> = {}) =>
  runTask('repo/bump', dir, {
    STAND_IN_CALLS: join(dir, 'calls'),
    ...Object.fromEntries(flags.map(flag => [`usage_${flag}`, 'true'])),
    ...env
  })

describe.concurrent('repo:bump', () => {
  it.for([
    ['minor', []],
    ['patch', ['patch']],
    ['major', ['major']]
  ] as const)('moves the version to the next %s release', async ([increment, flags], { expect, scratch }) =>
    expect(await run(scratch, [...flags])).toMatchObject({
      calls: [['pm', 'version', '--no-git-tag-version', increment]],
      code: 0
    })
  )

  it('moves only the version of the manifest to the exact one given', async ({ expect, scratch }) => {
    const manifest = await Bun.file(join(ROOT, 'package.json')).text()
    const { version } = JSON.parse(manifest) as { version: string }
    await Bun.write(join(scratch, 'package.json'), manifest)
    const env = { PATH: `${dirname(process.execPath)}:${process.env.PATH}`, usage_version: '999.0.1' }
    expect(await run(scratch, [], env)).toMatchObject({ code: 0 })
    expect(await Bun.file(join(scratch, 'package.json')).text()).toBe(
      manifest.replace(`"version": "${version}"`, '"version": "999.0.1"')
    )
  })

  it('refuses --major and --patch together, moving nothing', async ({ expect, scratch }) =>
    expect(await run(scratch, ['major', 'patch'])).toMatchObject({
      calls: [],
      code: 1,
      stderr: 'Pass --major or --patch, not both\n'
    }))

  it.for(['major', 'patch'])(
    'refuses an exact version beside --%s, moving nothing',
    async (flag, { expect, scratch }) =>
      expect(await run(scratch, [flag], { usage_version: '999.0.1' })).toMatchObject({
        calls: [],
        code: 1,
        stderr: 'Pass a version or --major or --patch, not both\n'
      })
  )
})
