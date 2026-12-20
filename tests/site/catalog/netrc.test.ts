import { chmod, link, readFile, readdir, rename, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { Netrc } from '../../../docs/.vitepress/catalog/netrc.ts'
import { it as scratchTest } from '../common/scratch.ts'

const HOST = 'www.space-track.org'
const LOGIN = { identity: 'observer', password: 'orbit-2026' }
const OTHERS = [
  '# urs.earthdata.nasa.gov stays as written',
  'machine urs.earthdata.nasa.gov',
  '  login reader',
  '  password "two words"',
  '',
  'macdef init',
  'machine www.space-track.org login inside-a-macro password ignored',
  '',
  'default login anonymous password guest',
  ''
].join('\n')

describe('a saved login', () => {
  it.each([
    ['an entry on one row', `machine ${HOST} login observer password orbit-2026\n`, LOGIN],
    ['an entry across rows', `machine ${HOST}\n  login observer\n  password orbit-2026\n`, LOGIN],
    [
      'quoted values',
      `machine ${HOST} login "observer" password "a \\"b\\"\\tc\\\\"`,
      { identity: 'observer', password: 'a "b"\tc\\' }
    ],
    ['an entry naming no password', `machine ${HOST} login observer`, { identity: 'observer' }],
    [
      'a password reading as a keyword',
      `machine ${HOST} login observer password machine`,
      { identity: 'observer', password: 'machine' }
    ],
    ['the machine inside a macro alone', OTHERS, {}],
    ['a commented entry alone', `# machine ${HOST} login observer password orbit-2026\n`, {}],
    ['an empty file', '', {}]
  ])('reads %s', (_, text, saved) => {
    expect(Netrc.parse(text).savedFor(HOST)).toEqual(saved)
  })

  it('refuses to choose between two entries for the machine', () => {
    const text = `machine ${HOST} login first password one\nmachine ${HOST} login second password two\n`
    expect(() => Netrc.parse(text).savedFor(HOST)).toThrow(/Duplicate/)
    expect(() => Netrc.parse(text).withLogin(HOST, LOGIN)).toThrow(/Duplicate/)
  })
})

describe('a rewritten file', () => {
  it.each([
    ['an empty file', '', ''],
    ['a file ending on its last newline', OTHERS, ''],
    ['a file ending without one', OTHERS.trimEnd(), '\n']
  ])('appends the entry to %s, leaving the rest as it was', (_, text, separator) => {
    expect(Netrc.parse(text).withLogin(HOST, LOGIN)).toBe(
      `${text}${separator}machine ${HOST} login observer password orbit-2026\n`
    )
  })

  it('replaces the entry in place, leaving every other entry, comment, and macro as it was', () => {
    const entry = `machine ${HOST}\n  login old\n  password stale # kept`
    const text = `${OTHERS}${entry}\nmachine example.org login else password other\n`
    expect(Netrc.parse(text).withLogin(HOST, LOGIN)).toBe(
      `${OTHERS}machine ${HOST}\n  login observer\n  password orbit-2026 # kept\n` +
        'machine example.org login else password other\n'
    )
  })

  it.each(['two words', 'a "quoted" part', 'back\\slash', 'tab\tand\nnewline\rreturn', '#leading', ''])(
    'reads back the password %j as it was written',
    password => {
      const written = Netrc.parse(OTHERS).withLogin(HOST, { identity: 'observer', password })
      expect(Netrc.parse(written).savedFor(HOST)).toEqual({ identity: 'observer', password })
    }
  )

  it('quotes a password opening on a comment mark', () => {
    expect(Netrc.parse(OTHERS).withLogin(HOST, { identity: 'observer', password: '#leading' })).toBe(
      `${OTHERS}machine ${HOST} login observer password "#leading"\n`
    )
  })
})

describe('saving the login', () => {
  scratchTest.for(['\n', '\r\n'])('keeps comments and macros with %j endings', async (end, { scratch }) => {
    const path = join(scratch, '.netrc')
    const text = [
      'machine other login reader # machine ' + HOST + ' login ignored',
      'macdef sample',
      'machine ' + HOST + ' login inside-a-macro',
      '',
      'machine ' + HOST,
      '  login old # password old',
      '  account kept',
      '  # comment between values',
      '  password "stale value"',
      'default login guest',
      ''
    ].join(end)
    await writeFile(path, text)
    await chmod(path, 0o640)
    const before = await stat(path)
    const netrc = await Netrc.read(path)
    await netrc.save(HOST, LOGIN)
    const after = await stat(path)
    expect(after.ino).not.toBe(before.ino)
    expect(after.mode).toBe(before.mode)
    expect(await readFile(path, 'utf8')).toBe(
      text.replace('login old', 'login observer').replace('"stale value"', 'orbit-2026')
    )
    expect(await readdir(scratch)).toEqual(['.netrc'])
  })

  scratchTest.for(['hard', 'symbolic'])('refuses a %s link before reading', async (kind, { scratch }) => {
    const path = join(scratch, '.netrc')
    const other = join(scratch, 'other')
    await writeFile(other, OTHERS)
    await (kind === 'hard' ? link : symlink)(other, path)
    await expect(Netrc.read(path)).rejects.toThrow(Error)
    expect(await readFile(other, 'utf8')).toBe(OTHERS)
  })

  scratchTest.for(['edit', 'replace', 'create'])('refuses an intervening %s', async (kind, { scratch }) => {
    const path = join(scratch, '.netrc')
    if (kind !== 'create') await writeFile(path, OTHERS)
    const netrc = await Netrc.read(path)
    if (kind === 'replace') {
      await writeFile(path + '.new', OTHERS)
      await rename(path + '.new', path)
    } else await writeFile(path, '# changed')
    await expect(netrc.save(HOST, LOGIN)).rejects.toThrow(/changed/)
    expect(await readFile(path, 'utf8')).toBe(kind === 'replace' ? OTHERS : '# changed')
    expect(await readdir(scratch)).toEqual(['.netrc'])
  })

  it('adds missing fields and ends an unterminated macro with the original line endings', () => {
    const source = 'machine other\r\nmacdef init\r\nlogin ignored'
    const text = Netrc.parse(source).withLogin(HOST, LOGIN)
    expect(text).toBe(source + '\r\n\r\nmachine ' + HOST + ' login observer password orbit-2026\r\n')
    expect(Netrc.parse(text).savedFor(HOST)).toEqual(LOGIN)
    const updated = Netrc.parse('machine ' + HOST + ' login old # note').withLogin(HOST, LOGIN)
    expect(Netrc.parse(updated).savedFor(HOST)).toEqual(LOGIN)
  })
})
