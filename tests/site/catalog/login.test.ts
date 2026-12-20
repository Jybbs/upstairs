import { spawnSync } from 'node:child_process'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

import { describe, expect, test, vi } from 'vitest'

import * as login from '../../../docs/.vitepress/catalog/login.ts'
import * as spacetrack from '../../../docs/.vitepress/catalog/spacetrack.ts'
import { it, tilded } from '../common/scratch.ts'
import * as answers from '../common/spacetrack.ts'

const CATALOG = join(import.meta.dirname, '../../../docs/.vitepress/catalog')
const DOWN = () => new Response('', { status: 503 })
const OTHERS = 'machine urs.earthdata.nasa.gov\n  login reader\n  password other\n'
const PASSWORD = 'orbit-2026'
const SAVED = `${OTHERS}machine www.space-track.org\n  login saved\n  password ${PASSWORD}\n`

/**
 * What a run of the task meets, meaning Space-Track's `replies`, the saved
 * `netrc`, a prompt where `prompt` holds, and a `wrangler` exiting with `set`.
 */
interface Pose {
  argv: string[]
  netrc: string
  replies: (() => Response)[]
  prompt?: boolean
  set?: number
}

/**
 * A pose beside the exit status and the one line the run returns, and the
 * `~/.netrc` it leaves, which is `netrc` unless `written` names another.
 */
interface Case extends Pose {
  line: string
  status: number
  written?: string
}

const entryOf = (identity: string) => `machine www.space-track.org login ${identity} password ${PASSWORD}`

/**
 * Runs the task in `home` as `pose` sets out, the prompt typing `observer` and
 * `PASSWORD`, returning what it printed, its status, the `~/.netrc` it left,
 * and every stand-in it called.
 */
const runIn = async (home: string, { argv, netrc, prompt = false, replies, set = 0 }: Pose) => {
  if (netrc !== '') await writeFile(join(home, '.netrc'), netrc)
  const fetcher = answers.answering(...replies)
  const lines = [] as string[]
  const io = {
    error: (line: string) => {
      lines.push(line)
    },
    home: home,
    print: (line: string) => {
      lines.push(line)
    },
    set: vi.fn(() => set),
    spaceTrack: new spacetrack.SpaceTrack(fetcher),
    ...(prompt ? { prompt: { ask: vi.fn(async () => 'observer'), conceal: async () => PASSWORD } } : {})
  }
  const status = await login.run(argv, io)
  const written = await readFile(join(home, '.netrc'), 'utf8').catch(() => '')
  return { fetcher, io, lines, status, written }
}

describe('a run of the task', () => {
  it.for<[string, Case]>([
    [
      'saves an accepted login, leaving the other entries',
      {
        argv: [],
        netrc: OTHERS,
        prompt: true,
        replies: [answers.ACCEPTED, answers.LOGGED],
        status: 0,
        line: 'Logged in to Space-Track and saved the login in ~/.netrc.',
        written: `${OTHERS}${entryOf('observer')}\n`
      }
    ],
    [
      'replaces the saved login in place',
      {
        argv: [],
        netrc: SAVED,
        prompt: true,
        replies: [answers.ACCEPTED, answers.LOGGED],
        status: 0,
        line: 'Logged in to Space-Track and saved the login in ~/.netrc.',
        written: SAVED.replace('login saved', 'login observer')
      }
    ],
    [
      'saves nothing where Space-Track rejects the login',
      {
        argv: [],
        netrc: SAVED,
        prompt: true,
        replies: [answers.REJECTED],
        status: 1,
        line:
          'Space-Track rejected the login, so check the username and password at ' +
          'https://www.space-track.org and run mise run catalog:login again.'
      }
    ],
    [
      'saves nothing where Space-Track answers with a server error',
      {
        argv: [],
        netrc: '',
        prompt: true,
        replies: [DOWN],
        status: 1,
        line:
          'Space-Track answered 503, so check https://www.space-track.org and run the task again once it ' + 'answers.'
      }
    ],
    [
      'asks nothing where no terminal is attached',
      {
        argv: [],
        netrc: SAVED,
        replies: [],
        status: 1,
        line: 'No terminal is attached, so run mise run catalog:login in a terminal to type the Space-Track ' + 'login.'
      }
    ],
    [
      'checks the saved login without writing',
      {
        argv: ['--check'],
        netrc: SAVED,
        replies: [answers.ACCEPTED, answers.LOGGED],
        status: 0,
        line: 'Space-Track accepted the saved login.'
      }
    ],
    [
      'fails a check Space-Track rejects',
      {
        argv: ['--check'],
        netrc: SAVED,
        replies: [answers.REJECTED],
        status: 1,
        line:
          'Space-Track rejected the saved login, so renew the account at ' +
          'https://www.space-track.org or save a new password through mise run catalog:login.'
      }
    ],
    [
      'fails a check Space-Track cannot be reached for',
      {
        argv: ['--check'],
        netrc: SAVED,
        replies: [
          () => {
            throw new TypeError('fetch failed')
          }
        ],
        status: 1,
        line:
          'Space-Track could not be reached, so check https://www.space-track.org and run the task again ' +
          'once it answers.'
      }
    ],
    [
      'fails a check with no login saved',
      {
        argv: ['--check'],
        netrc: OTHERS,
        replies: [],
        status: 1,
        line: 'No Space-Track login is saved in ~/.netrc, so save one through mise run catalog:login.'
      }
    ],
    [
      'fails a check where the saved entry names no password',
      {
        argv: ['--check'],
        netrc: `${OTHERS}machine www.space-track.org login saved\n`,
        replies: [],
        status: 1,
        line: 'No Space-Track login is saved in ~/.netrc, so save one through mise run catalog:login.'
      }
    ],
    [
      'sets the saved login on the catalog service',
      {
        argv: ['--worker'],
        netrc: SAVED,
        replies: [],
        status: 0,
        line: 'Set the Space-Track login as the catalog service’s secrets.'
      }
    ],
    [
      'fails where wrangler cannot set the secrets',
      {
        argv: ['--worker'],
        netrc: SAVED,
        replies: [],
        set: 1,
        status: 1,
        line:
          'Wrangler could not set the catalog service’s secrets, so check its Cloudflare login through ' +
          'bun x wrangler whoami from docs/ and run the task again.'
      }
    ],
    [
      'fails on a flag the task does not take',
      {
        argv: ['--force'],
        netrc: SAVED,
        replies: [],
        status: 1,
        line: 'Run mise run catalog:login with --check, --worker, both, or neither.'
      }
    ],
    [
      'fails on an argument the task does not take',
      {
        argv: ['--check', 'observer'],
        netrc: SAVED,
        replies: [],
        status: 1,
        line: 'Run mise run catalog:login with --check, --worker, both, ' + 'or neither.'
      }
    ],
    [
      'sets nothing with no login saved',
      {
        argv: ['--worker'],
        netrc: '',
        replies: [],
        status: 1,
        line: 'No Space-Track login is saved in ~/.netrc, so save one through mise run catalog:login.'
      }
    ]
  ])('%s, printing one line that carries no password', async ([, poses], { scratch }) => {
    const ran = await runIn(scratch, poses)
    expect(ran.status).toBe(poses.status)
    expect(ran.lines.map(tilded)).toEqual([poses.line])
    expect(ran.written).toBe(poses.written ?? poses.netrc)
    expect(ran.fetcher).toHaveBeenCalledTimes(poses.replies.length)
  })

  it('uses a keychain pair for checks and uploads without reading the file or printing it', async ({ scratch }) => {
    await mkdir(join(scratch, '.netrc'))
    vi.stubEnv('SPACE_TRACK_IDENTITY', 'private-account')
    vi.stubEnv('SPACE_TRACK_PASSWORD', 'private-password')
    const ran = await runIn(scratch, {
      argv: ['--check', '--worker'],
      netrc: '',
      replies: [answers.ACCEPTED, answers.LOGGED]
    })
    expect(ran.status).toBe(0)
    expect(ran.io.set).toHaveBeenCalledWith({
      SPACE_TRACK_IDENTITY: 'private-account',
      SPACE_TRACK_PASSWORD: 'private-password'
    })
    expect(ran.lines.join()).not.toContain('private-')
  })

  it('never mixes a partial keychain login with a saved login', async ({ scratch }) => {
    vi.stubEnv('SPACE_TRACK_PASSWORD', 'private-password')
    const ran = await runIn(scratch, { argv: ['--worker'], netrc: SAVED, replies: [] })
    expect(ran.status).toBe(1)
    expect(ran.io.set).not.toHaveBeenCalled()
    expect(ran.lines.join()).not.toContain('private-password')
  })

  it('creates the saved file readable by its owner alone', async ({ scratch }) => {
    await runIn(scratch, { argv: [], netrc: '', prompt: true, replies: [answers.ACCEPTED, answers.LOGGED] })
    expect((await stat(join(scratch, '.netrc'))).mode & 0o777).toBe(0o600)
  })

  it('keeps an edit made while waiting for login acceptance', async ({ scratch }) => {
    const path = join(scratch, '.netrc')
    await writeFile(path, SAVED)
    const accepts = async () => {
      await writeFile(path, OTHERS)
      return true
    }
    await expect(
      login.run([], {
        error: vi.fn(),
        home: scratch,
        print: vi.fn(),
        prompt: { ask: async () => 'observer', conceal: async () => PASSWORD },
        set: vi.fn(),
        spaceTrack: { accepts }
      })
    ).rejects.toThrow(/changed/)
    expect(await readFile(path, 'utf8')).toBe(OTHERS)
  })

  it('offers the username already saved', async ({ scratch }) => {
    const ran = await runIn(scratch, { argv: [], netrc: SAVED, prompt: true, replies: [answers.REJECTED] })
    expect(ran.io.prompt?.ask).toHaveBeenCalledWith('Space-Track username: ', 'saved')
  })

  it('checks the saved login before setting it as the secrets', async ({ scratch }) => {
    const pose = { argv: ['--check', '--worker'], netrc: SAVED, replies: [answers.REJECTED] }
    const ran = await runIn(scratch, pose)
    expect(ran.status).toBe(1)
    expect(ran.io.set).not.toHaveBeenCalled()
  })

  it('passes wrangler the saved login under the names the catalog service reads', async ({ scratch }) => {
    const pose = { argv: ['--check', '--worker'], netrc: SAVED, replies: [answers.ACCEPTED, answers.LOGGED] }
    const ran = await runIn(scratch, pose)
    expect(ran.io.set).toHaveBeenCalledWith({
      [spacetrack.SECRETS.identity]: 'saved',
      [spacetrack.SECRETS.password]: PASSWORD
    })
    expect(ran.lines).toHaveLength(2)
  })

  it('fails on a saved file it cannot read', async ({ scratch }) => {
    await mkdir(join(scratch, '.netrc'))
    const ran = runIn(scratch, { argv: ['--check'], netrc: '', replies: [] })
    await expect(ran).rejects.toMatchObject({ code: 'EISDIR' })
  })

  it('exits on the no-terminal line where its input is piped', async ({ scratch }) => {
    const offline = join(scratch, 'offline.ts')
    await writeFile(offline, 'globalThis.fetch = () => process.exit(2)\n')
    const ran = spawnSync(process.execPath, ['--preload', offline, join(CATALOG, 'login.ts')], {
      encoding: 'utf8',
      env: { ...process.env, HOME: scratch },
      input: '',
      timeout: 10_000
    })
    expect(ran.status).toBe(1)
    expect(ran.stdout).toBe('')
    expect(ran.stderr).toBe(
      'No terminal is attached, so run mise run catalog:login in a terminal to ' + 'type the Space-Track login.\n'
    )
  })
})

describe('wrangler', () => {
  const SECRETS = { [spacetrack.SECRETS.identity]: 'saved', [spacetrack.SECRETS.password]: PASSWORD }
  const spawned = (status: number | null) =>
    vi.fn<NonNullable<Parameters<typeof login.wrangler>[1]>>(() => ({ status }))

  test('sets the secrets through wrangler secret bulk, passing them as JSON on its input', () => {
    const spawn = spawned(0)
    expect(login.wrangler(SECRETS, spawn)).toBe(0)
    expect(spawn).toHaveBeenCalledWith(
      'bun',
      ['x', '--no-install', 'wrangler', 'secret', 'bulk', '--config', 'wrangler.json'],
      { cwd: CATALOG, input: JSON.stringify(SECRETS), stdio: ['pipe', 'ignore', 'ignore'] }
    )
  })

  test('fails where wrangler ends with no exit status', () => {
    expect(login.wrangler(SECRETS, spawned(null))).toBe(1)
  })
})

describe('a prompt', () => {
  /**
   * Answers one question of a prompt over stand-in streams with `typed`,
   * returning the answer and everything the prompt wrote.
   */
  const answered = async (ask: (prompt: login.Prompt) => Promise<string>, typed: string) => {
    const input = new PassThrough()
    const output = new PassThrough()
    let shown = ''
    output.on('data', chunk => {
      shown += chunk
    })
    const prompt = new login.Prompt(input, output)
    const answer = ask(prompt)
    input.write(`${typed}\r`)
    return { answer: await answer, shown }
  }

  test('keeps the username already typed in where Enter is pressed alone', async () => {
    expect((await answered(prompt => prompt.ask('Username: ', 'saved'), '')).answer).toBe('saved')
  })

  test('trims the spaces round a typed username', async () => {
    expect((await answered(prompt => prompt.ask('Username: '), '  observer ')).answer).toBe('observer')
  })

  test('shows the query and nothing of a concealed answer', async () => {
    const { answer, shown } = await answered(prompt => prompt.conceal('Password: '), PASSWORD)
    expect(answer).toBe(PASSWORD)
    expect(shown).toBe('Password: \n')
  })

  test('rejects a question Ctrl-C ends', async () => {
    const input = new PassThrough()
    const answer = new login.Prompt(input, new PassThrough()).ask('Username: ')
    input.write('\x03')
    await expect(answer).rejects.toMatchObject({ code: 'ABORT_ERR' })
  })

  test('leaves raw mode once each of two questions in a row is answered', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn() })
    const prompt = new login.Prompt(input, new PassThrough())
    const named = prompt.ask('Username: ', 'saved')
    input.write('\r')
    expect(await named).toBe('saved')
    expect(input.setRawMode).toHaveBeenLastCalledWith(false)
    const hidden = prompt.conceal('Password: ')
    input.write(`${PASSWORD}\r`)
    expect(await hidden).toBe(PASSWORD)
    expect(input.setRawMode.mock.calls).toEqual([[true], [false], [true], [false]])
  })
})
