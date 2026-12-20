/**
 * Reads and rewrites one machine's entry of a `.netrc` file, leaving every
 * other entry, comment, and macro as it was. A value holding whitespace, a
 * double quote, or a backslash is quoted with the escapes curl reads since
 * 7.84.0, per https://everything.curl.dev/usingcurl/netrc.html.
 */
import { constants }                  from 'node:fs'
import { link, open, rename, unlink } from 'node:fs/promises'

export interface Login {
  identity : string
  password : string
}

interface Token {
  end   : number
  start : number
  value : string
}

interface Entry {
  login?    : Token
  machine?  : Token
  password? : Token
}

/**
 * Reads through a single descriptor, refusing links and non-regular files.
 * Keep the identity of the file as well as its text for the check at save.
 */
const snapshotOf = async (path: string) => {
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const file  = await open(path, flags).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!file) return { mode: 0o600, path, stamp: null, text: '' }
  try {
    const stat = await file.stat({ bigint: true })
    if (stat.isDirectory()) throw Object.assign(new Error('The .netrc is a directory'), { code: 'EISDIR' })
    if (!stat.isFile() || stat.nlink !== 1n) throw new Error('Expected a regular .netrc without links')
    const stamp = `${stat.dev}/${stat.ino}/${stat.ctimeNs}/${stat.mtimeNs}`
    const text  = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.readFile())
    return { mode: Number(stat.mode) & 0o777, path, stamp, text }
  } finally {
    await file.close()
  }
}

type Snapshot = Awaited<ReturnType<typeof snapshotOf>>

const ESCAPES = { '\n': 'n', '\r': 'r', '\t': 't' } as { [character: string]: string }
/**
 * A comment, a quoted token capturing what sits between its quotes, or a
 * bare token.
 */
const TOKEN   = /#[^\r\n]*|"((?:\\.|[^"\\])*)"|(\S+)/g
const VALUED  = ['account', 'login', 'password'] as const
const ESCAPED = Object.fromEntries(Object.entries(ESCAPES).map(([character, escape]) => [escape, character]))

const quoted = (value: string) =>
  /^$|^#|[\s"\\]/.test(value)
    ? `"${value.replaceAll(/[\\"\n\r\t]/g, character => `\\${ESCAPES[character] ?? character}`)}"`
    : value

const unquoted = (value: string) =>
  value.replaceAll(/\\(.)/gs, (_, escape: string) => ESCAPED[escape] ?? escape)

/**
 * The token positions of one file, so an edit changes only credential values.
 */
export class Netrc {
  private constructor(
    readonly text             : string,
    private readonly entries  : Entry[],
    private readonly inMacro  : boolean,
    private readonly snapshot?: Snapshot
  ) {}

  /**
   * Reads the entries of `text`, skipping each comment line and each macro's
   * body up to the blank line ending it.
   */
  static parse(text: string, snapshot?: Snapshot) {
    const entries: Entry[] = []
    const pattern          = new RegExp(TOKEN)
    let inMacro            = false
    let key: (typeof VALUED)[number] | 'machine' | undefined
    for (let match; (match = pattern.exec(text)); ) {
      if (match[1] === undefined && match[2] === undefined) continue
      const value = match[2] ?? unquoted(match[1]!)
      const token = { end: pattern.lastIndex, start: match.index, value }
      const entry = entries.at(-1)
      if (key !== undefined) {
        if (entry && key !== 'account') entry[key] = token
        key = undefined
      } else if (value === 'machine' || value === 'default') {
        entries.push({})
        if (value === 'machine') key = value
      } else if (value === 'macdef') {
        const blank = /\r?\n[ \t]*\r?\n/g
        blank.lastIndex = pattern.lastIndex
        if (!blank.exec(text)) {
          inMacro = true
          break
        }
        pattern.lastIndex = blank.lastIndex
      } else key = VALUED.find(name => name === value)
    }
    return new Netrc(text, entries, inMacro, snapshot)
  }

  /**
   * Reads the entries of the file at `path`, reading none where no file is
   * there.
   */
  static async read(path: string) {
    const snapshot = await snapshotOf(path)
    return Netrc.parse(snapshot.text, snapshot)
  }

  /**
   * Returns the credentials for the one matching machine, omitting each
   * field absent from its entry.
   */
  savedFor(machine: string): Partial<Login> {
    const entry = this.entryFor(machine)
    return {
      ...entry?.login    && { identity: entry.login.value },
      ...entry?.password && { password: entry.password.value }
    }
  }

  /**
   * Changes the two values in place, inserting any missing field beside
   * the host. Apply the edits from the end to keep the offsets valid.
   */
  withLogin(machine: string, login: Login) {
    const entry    = this.entryFor(machine)
    const identity = quoted(login.identity)
    const password = quoted(login.password)
    if (!entry?.machine) {
      const end = this.text.includes('\r\n') ? '\r\n' : '\n'
      const gap = this.text && !this.text.endsWith('\n') ? end : ''
      return this.text + gap + (this.inMacro ? end : '')
           + `machine ${quoted(machine)} login ${identity} password ${password}${end}`
    }
    const { end } = entry.machine
    const edits   = []
    let missing   = ''
    for (const [key, value] of [['login', identity], ['password', password]] as const) {
      const token = entry[key]
      if (token) edits.push({ ...token, value })
      else missing += ` ${key} ${value}`
    }
    if (missing) edits.push({ end, start: end, value: missing })
    let text = this.text
    for (const edit of edits.sort((a, b) => b.start - a.start))
      text = text.slice(0, edit.start) + edit.value + text.slice(edit.end)
    return text
  }

  /**
   * Stages a complete replacement beside the original. The exclusive file
   * serializes writers, and a fresh snapshot guards edits made while a
   * login or token was being checked.
   */
  async save(machine: string, login: Login) {
    if (!this.snapshot) throw new Error('Read the .netrc before saving it')
    const { mode, path, stamp } = this.snapshot
    const text = this.withLogin(machine, login)
    const lock = path + '.lock'
    const file = await open(lock, 'wx', 0o600)
    let moved  = false
    try {
      try {
        await file.writeFile(text)
        await file.chmod(mode)
        await file.sync()
      } finally {
        await file.close()
      }
      const now = await snapshotOf(path)
      if (now.stamp !== stamp || now.text !== this.text) throw new Error('The .netrc changed before saving')
      if (stamp === null) await link(lock, path)
      else {
        await rename(lock, path)
        moved = true
      }
    } finally {
      if (!moved) await unlink(lock)
    }
  }

  private entryFor(machine: string) {
    const matches = this.entries.filter(entry => entry.machine?.value.toLowerCase() === machine.toLowerCase())
    if (matches.length > 1) throw new Error(`Duplicate .netrc entries for ${machine}`)
    return matches[0]
  }
}
