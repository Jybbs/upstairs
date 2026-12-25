/**
 * Decides whether a pull request's run calls `🛰️ Deploy`, holding the files
 * the pull request changes against the paths a push to `main` deploys on, so
 * one list decides both.
 */
import { $, Glob, YAML } from 'bun'
import { appendFile } from 'node:fs/promises'

interface ChangedFile {
  filename: string
  previous_filename?: string
}

interface Deploy {
  on: { push: { paths: string[] } }
}

/**
 * The most files GitHub lists for one pull request.
 */
const LISTED = 3000
const WORKFLOW = '.github/workflows/deploy.yml'

/**
 * The globs the `push` trigger of the workflow in `text` filters by.
 */
export const patternsOf = (text: string) => (YAML.parse(text) as Deploy).on.push.paths

/**
 * Whether any of `files`, by its name or the name it was renamed from, matches
 * one of `patterns`, counting a list GitHub may have cut short as matching.
 */
export const touches = (files: ChangedFile[], patterns: string[]) => {
  const globs = patterns.map(pattern => new Glob(pattern))
  return (
    files.length >= LISTED ||
    files.some(({ filename, previous_filename: previous }) =>
      globs.some(glob => glob.match(filename) || (previous !== undefined && glob.match(previous)))
    )
  )
}

if (import.meta.main) {
  const url = `repos/${process.env.GITHUB_REPOSITORY}/pulls/${process.env.PULL}/files?per_page=100`
  const pages: ChangedFile[][] = await $`gh api --paginate --slurp ${url}`.json()
  const output = `deploy=${touches(pages.flat(), patternsOf(await Bun.file(WORKFLOW).text()))}`
  console.log(output)
  await appendFile(process.env.GITHUB_OUTPUT ?? '/dev/stdout', `${output}\n`)
}
