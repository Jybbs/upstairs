import { glob, mkdtemp, mkdtempDisposable } from 'node:fs/promises'
import { tmpdir }                           from 'node:os'
import { join }                             from 'node:path'
import { parseArgs }                        from 'node:util'

import { $, TOML, semver } from 'bun'

import { FILE } from '../lib/orbit/catalog.ts'

type CargoManifest = Record<'dependencies' | 'dev-dependencies', Record<string, Requirement>>

/**
 * One line of a crate's file in the sparse index, trimmed to the fields read.
 */
interface CrateRelease {
  pubtime : string
  vers    : string
  yanked  : boolean
}

type Edit = (tree: string, pin: Pin, run: Run, env: Record<string, string>) => Promise<void>

/**
 * A pin's version beside the newest release the tool that owns it reports.
 */
export interface Lag {
  current : string
  newest  : string
}

interface Ran {
  exitCode : number
  output   : string
}

type Read = (root: string, registries: Registries) => Promise<Pin[]>

/**
 * The newest release at least `WINDOW` old, beside each release past it that
 * the window still holds back.
 */
export interface Released {
  newest  : string
  waiting : Waiting[]
}

/**
 * A package `bun outdated` lists, with its newest release inside the window
 * and whether a later release stands outside it.
 */
export interface Outdated {
  held   : boolean
  newest : string
}

/**
 * Reads the newest release of each pin a source declares. A tool, a package,
 * and an action come from the report of the command that upgrades it, while a
 * crate and a package under `overrides` come from their registries, each only
 * as far as the window admits.
 */
export interface Registries {
  actions(): Promise<Map<string, string>>
  crate(name: string): Promise<Released>
  pack(name: string, current: string): Promise<Released>
  packs(): Promise<Map<string, Outdated>>
  tools(): Promise<Map<string, Lag>>
}

type Requirement = string | { version: string }

/**
 * Runs `command` in `cwd` under `env`, returning its exit status and its
 * output, standard error included.
 */
export type Run = (command: string[], cwd: string, env?: Record<string, string>) => Promise<Ran>

type Source = keyof typeof MANIFESTS

/**
 * A release inside the window, with the time it leaves it.
 */
export interface Waiting {
  clears  : string
  version : string
}

/**
 * The checks a trial runs in its copy of the tree once every lockfile is
 * resolved again, each run as `mise run <check>`.
 */
export const CHECKS = ['site:check', 'lock:check', 'crate:test']
/**
 * The keys of `package.json` whose pins `bun update` moves, which leaves
 * `overrides` as it stands.
 */
const DEPENDENCY_KEYS = ['dependencies', 'devDependencies'] as const
/**
 * The edit writing a lifted pin into a tree, by the source declaring it, which
 * leaves each pin of a linked set that stands below its own newest release to
 * a plain edit of its line, since the tool upgrades only to its own.
 */
const EDITS = {
  actions: async (tree, { name }, run, env) => {
    await must([...PINACT, '--include', `^${RegExp.escape(name)}(/|$)`], tree, run, env)
  },

  bun: async (tree, { current, lowered, name, newest }, run, env) => {
    const path   = join(tree, MANIFESTS.bun)
    const before = await Bun.file(path).json()
    if (!lowered && DEPENDENCY_KEYS.some(key => before[key]?.[name] !== undefined)) {
      await must(['bun', 'update', '--latest', '--exact', '--lockfile-only', name], tree, run, env)
    }
    const manifest = await Bun.file(path).json()
    for (const key of PACKAGE_KEYS) {
      if (manifest[key]?.[name] === current) manifest[key][name] = newest
    }
    await Bun.write(path, `${JSON.stringify(manifest, null, 2)}\n`)
  },

  cargo: (tree, { current, name, newest }) =>
    editLine(join(tree, MANIFESTS.cargo), name, `=${current}`, `=${newest}`),

  mise: async (tree, { current, lowered, name, newest }, run, env) => {
    if (lowered) await editLine(join(tree, MANIFESTS.mise), name, current, newest)
    else await must(['mise', 'lock', `${name}@${newest}`], tree, run, env)
  }
} satisfies Record<Source, Edit>
/**
 * The record of held pins, each a pin's name keyed to the reason it stays.
 */
export const HOLDS = '.mise/holds.toml'
/**
 * The sets of pins that move together, each set lifting to the lowest of its
 * members' newest versions and held whole where one member is, joined by the
 * `@zag-js` packages `Pins.read` finds in `package.json`.
 */
const LINKS = [
  ['github:wasm-bindgen/wasm-bindgen', 'wasm-bindgen'], ['bun', '@types/bun'], ['vitest', '@vitest/coverage-istanbul']
]
const MANIFESTS = {
  actions : ['.github/workflows/*.yml', '.github/actions/*/action.yml'],
  bun     : 'package.json',
  cargo   : 'rust/Cargo.toml',
  mise    : '.mise/config.toml'
}
const PACKAGE_KEYS = ['dependencies', 'devDependencies', 'overrides'] as const
const PREPARE      = [['mise', 'lock'], ['mise', 'install'], ['mise', 'run', 'lock:sync']]
/**
 * The seconds a crate or package release must stand before a lockfile takes
 * it, which `bunfig.toml` and `CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE` in
 * `.mise/config.toml` each set to the same span.
 */
export const WINDOW = 259_200
/**
 * The days `WINDOW` spans, as the tools that count in days take them.
 */
const DAYS = String(WINDOW / 86_400)
/**
 * The `pinact` command moving each action to its newest release inside the
 * window, to which a caller adds the flag choosing between writing and a diff.
 */
const PINACT = ['pinact', 'run', '--update', '--min-age', DAYS]
/**
 * The reader listing every pin a source declares beside its newest release.
 */
const READERS = {
  actions: async (root, registries) => {
    const uses = new Map<string, string>()
    for (const path of await pathsOf(root, MANIFESTS.actions)) {
      for (const [, name, commit, tag] of (await Bun.file(path).text()).matchAll(USES)) {
        uses.set(name, tag ?? commit.slice(0, 7))
      }
    }
    const newest = await registries.actions()
    return [...uses].map(([name, current]) => new Pin('actions', name, current, newest.get(name) ?? current))
  },

  bun: async (root, registries) => {
    const manifest = await Bun.file(join(root, MANIFESTS.bun)).json()
    const pins     = new Map(PACKAGE_KEYS.flatMap(key => Object.entries<string>(manifest[key] ?? {})))
    const outdated = await registries.packs()
    const managed  = new Set(DEPENDENCY_KEYS.flatMap(key => Object.keys(manifest[key] ?? {})))
    return Promise.all([...pins].map(async ([name, current]) => {
      const row = outdated.get(name)
      if (!managed.has(name)) {
        const { newest, waiting } = await registries.pack(name, current)
        return new Pin('bun', name, current, newest, waiting)
      }
      const waiting = row?.held ? (await registries.pack(name, current)).waiting : []
      return new Pin('bun', name, current, row?.newest ?? current, waiting)
    }))
  },

  cargo: async (root, registries) => {
    const manifest = await tomlOf<CargoManifest>(root, MANIFESTS.cargo)
    const pins     = Object.entries({ ...manifest.dependencies, ...manifest['dev-dependencies'] })
    return Promise.all(pins.map(async ([name, requirement]) => {
      const { newest, waiting } = await registries.crate(name)
      return new Pin('cargo', name, versionOf(requirement).replace(/^=/, ''), newest, waiting)
    }))
  },

  mise: async (root, registries) => {
    const { tools } = await tomlOf<{ tools: Record<string, Requirement> }>(root, MANIFESTS.mise)
    const lags      = await registries.tools()
    return Object.entries(tools).map(([name, requirement]) => {
      const current = versionOf(requirement)
      return new Pin('mise', name, current, lags.get(name)?.newest ?? current)
    })
  }
} satisfies Record<Source, Read>
/**
 * A line of pinact's diff that writes an action's new commit and version
 * comment, capturing the repository and the version.
 */
const CHANGED = /^\+.*?\b([\w.-]+\/[\w.-]+)(?:\/[\w.-]+)*@[0-9a-f]{40} +# *(\S+)/gm
/**
 * An action pinned by commit, as a workflow step's `uses` names it, capturing
 * the repository ahead of any path to an action inside it, and the version
 * comment pinact reads after the commit.
 */
const USES = /\b([\w.-]+\/[\w.-]+)(?:\/[\w.-]+)*@([0-9a-f]{40})(?: +# *(\S+))?/g
/**
 * The catalog file a trial copies into its tree, which no commit holds.
 */
const catalogFile = join('docs/public', FILE)

/**
 * Reads the version at a bare, quoted or dotted key. TOML resolves the
 * quoting and separates keys even where a quoted name contains an equals sign.
 */
const pinOn = (line: string, key: string) => {
  let value: unknown
  try {
    value = TOML.parse(line + '\n')
  } catch {
    return
  }
  const parts: string[] = []
  while (value && typeof value === 'object') {
    if (parts.join('.') === key) return (value as { version?: string }).version
    const entries = Object.entries(value)
    if (entries.length !== 1) return
    const [[name, field]] = entries
    parts.push(name)
    value = field
  }
  if (parts.join('.') === key) return value
}

/**
 * Changes just the quoted version, leaving comments and other fields that
 * happen to carry the same text alone. Require one matching assignment
 * before writing any part of the file.
 */
export const editLine = async (path: string, key: string, from: string, to: string) => {
  const lines   = (await Bun.file(path).text()).split('\n')
  const matches = []
  for (const [index, line] of lines.entries()) {
    if (!line.includes('=') || pinOn(line, key) === undefined) continue
    matches.push(index)
  }
  if (!matches.length) throw new Error(`Missing key ${key} in ${path}`)
  if (matches.length > 1) throw new Error(`Ambiguous key ${key} in ${path}`)
  const [index] = matches
  const line    = lines[index]
  const quoted  = new RegExp(`(["'])${RegExp.escape(from)}\\1`, 'g')
  if (pinOn(line, key) !== from) throw new Error(`Expected version ${from} for key ${key} in ${path}`)
  for (const match of line.matchAll(quoted)) {
    const start  = match.index + 1
    const edited = line.slice(0, start) + to + line.slice(start + from.length)
    if (pinOn(edited, key) !== to) continue
    lines[index] = edited
    await Bun.write(path, lines.join('\n'))
    return
  }
  throw new Error(`Missing version ${from} for key ${key} in ${path}`)
}

const fetched = async (url: string) => {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return response.text()
}

/**
 * Reads the holds `HOLDS` records in the tree at `root`, none where the file
 * is missing.
 */
const holdsOf = async (root: string): Promise<Record<string, string>> =>
  await Bun.file(join(root, HOLDS)).exists() ? tomlOf(root, HOLDS) : {}

/**
 * Runs `command` in `cwd`, returning its output, or throwing with that output
 * where it fails.
 */
const must = async (command: string[], cwd: string, run: Run, env?: Record<string, string>) => {
  const { exitCode, output } = await run(command, cwd, env)
  if (exitCode) throw new Error(`${command.join(' ')} failed with ${output.trim()}`)
  return output
}

const pathsOf = async (root: string, patterns: string[]) =>
  (await Array.fromAsync(glob(patterns, { cwd: root }))).toSorted().map(path => join(root, path))

/**
 * Pads each cell of `rows` to its column's width, trimming each line's end.
 */
const gridOf = (rows: string[][]) => {
  const widths = rows[0].map((_, column) => Math.max(...rows.map(row => row[column].length)))
  return rows
    .map(row => row.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd())
    .join('\n')
}

/**
 * Lists below `table` each release a window holds back from a pin, with the
 * time it clears, nothing where none waits.
 */
const pendingOf = (table: string, pins: Pin[]) => {
  const rows = pins
    .toSorted((one, other) => `${one.source} ${one.name}`.localeCompare(`${other.source} ${other.name}`))
    .flatMap(pin => pin.waiting.map(({ clears, version }) => [pin.source, pin.name, version, clears]))
  return rows.length ? `${table}\n\n${gridOf([['SOURCE', 'PIN', 'WAITING', 'CLEARS'], ...rows])}` : table
}

/**
 * Lays `lifts` out as one table naming each pin's source, current version,
 * newest version, and hold, adding the result of each lift's trial, or `held`,
 * where `results` is given.
 */
const tableOf = (lifts: Lift[], results?: Map<Lift, string[]>) => {
  const trial = (lift: Lift, failures = results?.get(lift) ?? []) => lift.held
    ? 'held'
    : failures.length ? `fails ${failures.join(', ')}` : 'passes'
  return gridOf([
    ['SOURCE', 'PIN', 'CURRENT', 'NEWEST', 'HOLD', ...results ? ['TRIAL'] : []],
    ...lifts.flatMap(lift => lift.pins.map(pin => [
      pin.source, pin.name, pin.current, pin.newest, lift.hold ?? '', ...results ? [trial(lift)] : []
    ]))
  ])
}

/**
 * Splits a package's `[version, published]` pairs at `WINDOW` ago into the
 * highest version published before then and each higher version held back
 * with the time it clears, failing where none stands old enough.
 */
const released = (name: string, versions: string[][]): Released => {
  const cleared = (published: string) => new Date(Date.parse(published) + WINDOW * 1000)
  const sorted  = versions
    .toSorted(([one], [other]) => semver.order(one, other))
  const open    = sorted.filter(([, published]) => cleared(published) <= new Date())
  const newest  = open.at(-1)?.[0]
  if (newest === undefined) throw new Error(`${name} has no release older than the window`)
  return {
    newest,
    waiting: sorted.filter(([version]) => semver.order(version, newest) > 0)
      .map(([version, published]) => ({ clears: cleared(published).toISOString(), version }))
  }
}

const tomlOf = async <T>(root: string, path: string) =>
  TOML.parse(await Bun.file(join(root, path)).text()) as T

/**
 * Lists each tracked file in the tree at `root` that differs from its last
 * commit, leaving out `HOLDS`, which no trial reads.
 */
const uncommitted = async (root: string, run: Run) => {
  const command = ['git', 'status', '--porcelain', '--untracked-files=no', '--', '.', `:!${HOLDS}`]
  const status  = await must(command, root, run)
  return status.split('\n').filter(Boolean).map(line => line.slice(3))
}

const versionOf = (requirement: Requirement) =>
  typeof requirement === 'string' ? requirement : requirement.version

/**
 * Runs the task for `args`, recording the hold `--hold <pin> <reason>` names,
 * then returning the table of every lift, with each unheld lift tried in a
 * scratch folder under `--try` and the passing ones written into `root` under
 * `--write`, each of the two refusing a tree whose tracked files differ from
 * its last commit.
 */
export const lift = async (
  args       : string[],
  root       : string,
  registries : Registries = new LiveRegistries(root),
  run        : Run        = shell
): Promise<string> => {
  const { positionals, values } = parseArgs({
    allowPositionals : true,
    args             : args,
    options          : { hold: { type: 'string' }, try: { type: 'boolean' }, write: { type: 'boolean' } }
  })
  const trying  = values.try || values.write
  const changed = trying ? await uncommitted(root, run) : []
  if (changed.length) {
    throw new Error(`--try and --write lift the last commit, refusing a change to ${changed.join(', ')}`)
  }
  const read  = await Pins.read(root, registries)
  const pins  = values.hold === undefined ? read : await read.hold(root, values.hold, positionals.join(' '))
  const lifts = pins.lifts
  const tried = lifts.filter(lift => !lift.held)
  if (!trying || !tried.length) return pendingOf(tableOf(lifts), pins.pins)
  await using scratch = await mkdtempDisposable(join(tmpdir(), 'upstairs-lift-'))
  return pendingOf(tableOf(lifts, await new Bench(root, scratch.path, run).results(tried, values.write)), pins.pins)
}

/**
 * Runs `command` through Bun's shell, which passes each element as one
 * argument.
 */
export const shell: Run = async (command, cwd, env) => {
  const result = await $`${command}`.cwd(cwd).env(env ?? process.env).nothrow().quiet()
  return { exitCode: result.exitCode, output: `${result.stdout}${result.stderr}` }
}

/**
 * Copies the tree's last commit into a scratch folder for each trial, writes a
 * set of lifts into it, resolves every lockfile again, and runs `CHECKS`
 * there, with every tool mise and rustup install landing in that folder.
 */
export class Bench {
  constructor(readonly root: string, readonly scratch: string, readonly run: Run = shell) {}

  /**
   * The environment each command of a trial runs under, which drops every
   * variable an enclosing mise run set and points mise, rustup, and Cargo
   * at folders under `scratch`.
   */
  get env(): Record<string, string> {
    const kept = Object.entries(process.env)
      .filter((entry): entry is [string, string] => entry[1] !== undefined && !/^_*MISE_/.test(entry[0]))
    const home = (name: string) => join(this.scratch, 'homes', name)
    return {
      ...Object.fromEntries(kept),
      CARGO_HOME                : home('cargo'),
      MISE_CACHE_DIR            : home('mise-cache'),
      MISE_CONFIG_DIR           : home('mise-config'),
      MISE_DATA_DIR             : home('mise-data'),
      MISE_STATE_DIR            : home('mise-state'),
      MISE_TRUSTED_CONFIG_PATHS : this.scratch,
      RUSTUP_HOME               : home('rustup')
    }
  }

  /**
   * Tries `lifts` together and, where that fails, each on its own, returning
   * the steps and checks each lift fails, empty for a passing one. Under
   * `write`, the passing lifts land in `root` once a trial of them together
   * passes, as the files that trial changed.
   */
  async results(lifts: Lift[], write = false): Promise<Map<Lift, string[]>> {
    const together = await this.trial(lifts, write)
    if (!together.length || lifts.length === 1) return new Map(lifts.map(lift => [lift, together]))
    const results = new Map<Lift, string[]>()
    for (const lift of lifts) results.set(lift, await this.trial([lift]))
    const passing = lifts.filter(lift => !results.get(lift)?.length)
    if (write && passing.length) {
      const failures = await this.trial(passing, true)
      passing.forEach(lift => results.set(lift, failures.map(name => `${name} together`)))
    }
    return results
  }

  /**
   * Writes `lifts` into a fresh copy of the tree's last commit and runs each
   * step and check there, returning the name of each that fails and copying
   * the changed files into `root` under `write` where none does.
   */
  async trial(lifts: Lift[], write = false): Promise<string[]> {
    const tree = await mkdtemp(join(this.scratch, 'tree-'))
    await must(['git', 'worktree', 'add', '--detach', tree, 'HEAD'], this.root, this.run)
    try {
      const catalog = Bun.file(join(this.root, catalogFile))
      if (await catalog.exists()) await Bun.write(join(tree, catalogFile), catalog)
      for (const pin of lifts.flatMap(lift => lift.pins)) {
        try {
          await pin.writeInto(tree, this.run, this.env)
        } catch (error) {
          console.error(`${(error as Error).message}\nin ${tree}`)
          return [`write ${pin.name}`]
        }
      }
      const failures = await this.failures(tree)
      if (write && !failures.length) await this.copyChanges(tree)
      return failures
    } finally {
      await must(['git', 'worktree', 'remove', '--force', tree], this.root, this.run)
    }
  }

  private async copyChanges(tree: string) {
    const changed = await must(['git', 'diff', '--name-only'], tree, this.run)
    for (const path of changed.split('\n').filter(Boolean)) {
      await Bun.write(join(this.root, path), Bun.file(join(tree, path)))
    }
  }

  /**
   * Runs the steps resolving every lockfile, stopping at the first that fails,
   * then every check, returning the name of each that fails.
   */
  private async failures(tree: string): Promise<string[]> {
    for (const step of PREPARE) {
      if (await this.fails(step, tree)) return [step.slice(1).join(' ')]
    }
    const failing = []
    for (const check of CHECKS) {
      if (await this.fails(['mise', 'run', check], tree)) failing.push(check)
    }
    return failing
  }

  /**
   * Runs `command` in `tree`, printing the last 40 lines of its output to
   * standard error where it fails.
   */
  private async fails(command: string[], tree: string) {
    const { exitCode, output } = await this.run(command, tree, this.env)
    if (exitCode) {
      const tail = output.split('\n').slice(-40).join('\n')
      console.error(`${command.join(' ')} failed in ${tree}\n${tail}`)
    }
    return exitCode !== 0
  }
}

/**
 * One move a lift makes, meaning a pin behind its newest release together with
 * each pin `LINKS` and the `@zag-js` packages of `package.json` tie to it, and
 * the reason a hold keeps them in place.
 */
class Lift {
  constructor(readonly pins: Pin[], readonly hold?: string) {}

  get held(): boolean {
    return this.hold !== undefined
  }
}

/**
 * Reads the newest releases from `mise outdated`, `bun outdated`, and
 * `pinact`, each as it reports them, and from crates.io's sparse index and
 * npm's registry for the crates and the packages those leave out.
 */
export class LiveRegistries implements Registries {
  constructor(readonly root: string, readonly run: Run = shell) {}

  /**
   * The newest release inside the window of each action pinact would move,
   * keyed by its repository, read from the changed lines of its diff, which
   * pinact exits 1 on.
   */
  async actions() {
    const { exitCode, output } = await this.run([...PINACT, '--diff'], this.root)
    if (exitCode && !/^\+/m.test(output)) throw new Error(`pinact run failed with ${output.trim()}`)
    return new Map(Array.from(output.matchAll(CHANGED), ([, name, tag]) => [name, tag]))
  }

  /**
   * The highest release of the crate that is neither yanked nor a prerelease
   * and at least `WINDOW` old, with each later one the window holds back,
   * read from the crate's file in the sparse index, whose path follows
   * https://doc.rust-lang.org/cargo/reference/registry-index.html#index-files.
   */
  async crate(name: string) {
    const lower    = name.toLowerCase()
    const prefix   = lower.length < 3 ? `${lower.length}` : lower.length === 3
      ? `3/${lower[0]}`
      : `${lower.slice(0, 2)}/${lower.slice(2, 4)}`
    const text     = await fetched(`https://index.crates.io/${prefix}/${lower}`)
    const releases = text.split('\n').filter(Boolean).map(line => JSON.parse(line) as CrateRelease)
    const stable   = releases.filter(release => !release.yanked && !release.vers.includes('-'))
    if (!stable.length) throw new Error(`${name} has no stable release`)
    return released(name, stable.map(release => [release.vers, release.pubtime]))
  }

  /**
   * The package's release at least `WINDOW` old that stands highest at or
   * below its `latest` dist-tag, or for a prerelease pin the highest version
   * any dist-tag names, with each later one the window holds back, reading
   * the full document only where a tag stands past `current`. `bun update`
   * moves no package under `overrides`, and `bun outdated` reads no held-back
   * release, so each comes from here.
   */
  async pack(name: string, current: string) {
    const tags    = JSON.parse(await fetched(`https://registry.npmjs.org/-/package/${name}/dist-tags`))
    const highest = Object.values<string>(tags).toSorted(semver.order).at(-1)
    const target  = current.includes('-') && highest ? highest : tags.latest
    if (semver.order(target, current) <= 0) return { newest: target, waiting: [] }
    const { time, versions } = JSON.parse(await fetched(`https://registry.npmjs.org/${name}`))
    return released(name, Object.entries<string>(time).filter(([version]) =>
      version in versions && semver.order(version, target) <= 0 && (current.includes('-') || !version.includes('-'))))
  }

  /**
   * Each package `bun outdated` lists, with the newest release in its last
   * column and whether that column marks a later release the window holds
   * back, read from the table it prints.
   */
  async packs() {
    const rows = (await must(['bun', 'outdated'], this.root, this.run)).split('\n')
      .filter(line => line.startsWith('|') && !/^[|-]+$/.test(line))
      .map(line => line.split('|').slice(1, -1).map(cell => cell.trim()))
      .filter(([name]) => name !== 'Package')
    return new Map(rows.map(([name, , , latest]) => [
      name.replace(/ \((?:dev|optional|peer)\)$/, ''),
      { held: latest.endsWith('*'), newest: latest.replace(/ \*$/, '') }
    ]))
  }

  /**
   * Each tool of the project's config that `mise outdated` lists, meaning
   * each one behind its newest release or not yet installed, with the
   * request it pins and the release `mise upgrade --bump` would write over
   * it, which is the request again where it has none.
   */
  async tools() {
    const outdated: Record<string, { bump: string | null, requested: string }> =
      JSON.parse(await must(['mise', 'outdated', '--bump', '--no-global', '--json'], this.root, this.run))
    return new Map(Object.entries(outdated).map(([name, { bump, requested }]) =>
      [name, { current: requested, newest: bump ?? requested }]))
  }
}

/**
 * One pin a source declares, with the version it stands at and the newest
 * release of what it pins, where an action's versions are the tags its
 * comments and pinact name, and whether a set it links to holds it below that
 * release.
 */
class Pin {
  constructor(
    readonly source   : Source,
    readonly name     : string,
    readonly current  : string,
    readonly newest   : string,
    readonly waiting  : Waiting[] = [],
    readonly lowered  = false
  ) {}

  /**
   * Whether the newest release stands past the pin, compared by tag for an
   * action, whose current tag may be a short commit, and by version for every
   * other source.
   */
  get behind(): boolean {
    return this.source === 'actions'
      ? this.newest !== this.current
      : semver.order(this.newest, this.current) > 0
  }

  /**
   * The same pin with `version` as its newest release, lowered where that is
   * below the release its own tool reports.
   */
  at(version: string): Pin {
    return new Pin(this.source, this.name, this.current, version, this.waiting, version !== this.newest)
  }

  /**
   * Writes the pin's newest release into the tree at `tree` through the tool
   * that owns it, which resolves its own lockfile, under `env`.
   */
  async writeInto(tree: string, run: Run, env: Record<string, string>) {
    if (this.behind) await EDITS[this.source](tree, this, run, env)
  }
}

/**
 * Every pin the sources declare in one tree beside the holds recorded there.
 */
class Pins {
  constructor(
    readonly pins  : Pin[],
    readonly holds : Record<string, string>,
    readonly links : string[][] = LINKS
  ) {}

  /**
   * Reads every pin in the tree at `root`, asking `registries` for the newest
   * release of each, and the holds `HOLDS` records.
   */
  static async read(root: string, registries: Registries): Promise<Pins> {
    const pins = await Promise.all(Object.values(READERS).map(read => read(root, registries)))
    const all  = pins.flat()
    const zag  = all.filter(pin => pin.source === 'bun' && pin.name.startsWith('@zag-js/'))
    return new Pins(all, await holdsOf(root), [...LINKS, zag.map(pin => pin.name)])
  }

  /**
   * One lift per pin behind its newest release, a linked set lifting to the
   * lowest newest release among its members and carrying the hold of any of
   * them, in the order of the sources and then of the names.
   */
  get lifts(): Lift[] {
    const linked = (pin: Pin) => this.links.find(names => names.includes(pin.name)) ?? [pin.name]
    const seen   = new Set<string>()
    return this.pins
      .toSorted((one, other) => `${one.source} ${one.name}`.localeCompare(`${other.source} ${other.name}`))
      .flatMap(pin => {
        if (seen.has(pin.name)) return []
        const names   = linked(pin)
        const members = this.pins.filter(other => names.includes(other.name))
        members.forEach(member => seen.add(member.name))
        const version = members.map(member => member.newest).toSorted(semver.order)[0]
        const moved   = members.map(member => member.at(version)).filter(member => member.behind)
        if (!moved.length) return []
        return [new Lift(moved, members.map(member => this.holds[member.name]).find(Boolean))]
      })
  }

  /**
   * Records `reason` as the hold on the pin named `name` in the tree at `root`,
   * replacing any earlier reason, and returns these pins with that hold.
   */
  async hold(root: string, name: string, reason: string): Promise<Pins> {
    if (!reason) throw new Error(`--hold ${name} takes a reason after the pin`)
    if (!this.pins.some(pin => pin.name === name)) throw new Error(`--hold ${name} names no pin`)
    const holds = { ...this.holds, [name]: reason }
    await Bun.write(join(root, HOLDS), TOML.stringify(holds))
    return new Pins(this.pins, holds, this.links)
  }
}

if (import.meta.main) console.log(await lift(process.argv.slice(2), process.cwd()))
