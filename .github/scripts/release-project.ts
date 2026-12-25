/**
 * What this repository sets for `release.ts`, whose run it starts: the version
 * `package.json` names on `main`, the form a version takes and the bare tag it
 * carries, the draft workflow and its name, the milestone a minor's first
 * release closes and each version bump of that minor takes, no step past
 * reading the tag back, and the words and command of the pull request that
 * numbers the next release, which merges on its own.
 */
import { FILES } from '../../docs/.vitepress/tools/repository.ts'
import { ghOf, jsonOf } from './gh.ts'
import * as release from './release.ts'

export const PROJECT: release.Project = {
  branch: 'main',
  checks: [],
  confirms: [],
  draftName: 'Draft',
  draftWorkflow: 'draft.yml',
  manifest: FILES.manifest,
  readsAlerts: true,
  repository: 'repos/{owner}/{repo}',
  tagPrefix: '',
  versionForm: /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/,
  versionIn: manifest => (JSON.parse(manifest) as { version: string }).version,

  bump: {
    auto: true,
    command: next => ['mise', 'run', 'bump', next],
    label: '🗜️ build',
    milestoneOf: next => minorOf(next),
    template: '.github/pull_request_template.md',

    body: next =>
      [
        'The version `main` names has published, so the `🛰️ Draft` workflow fails on every push. ' +
          `Moving the version to \`${next}\` lets it open the next draft.`,
        '',
        '### Requirements',
        '',
        `1. Move \`version\` in \`package.json\` to \`${next}\``,
        '2. Change nothing else'
      ].join('\n'),

    commit: next => `chore(build): bump version to ${next}\n\n- Move the version in \`package.json\` to ${next}`,

    sections: next => ({
      'Quick Summary': `Numbers the next release \`${next}\`, so no change lands under a version already published.`,
      'Key Changes': `- Sets \`version\` in \`package.json\` to \`${next}\``
    })
  },

  lineOf: version => {
    const [, , patch] = partsOf(version)
    return patch === 0 ? minorOf(version) : undefined
  },

  nextLineOf: version => {
    const [major, minor] = partsOf(version)
    return `${major}.${minor + 1}`
  },

  releases: async gh => {
    const args = ['api', '--paginate', '--slurp', `${PROJECT.repository}/releases`]
    return (await jsonOf<release.ListedRelease[][]>(gh, args)).flat()
  }
}

/**
 * The minor line `version` belongs to.
 */
const minorOf = (version: string) => partsOf(version).slice(0, 2).join('.')

/**
 * The major, minor, and patch numbers of `version`.
 */
const partsOf = (version: string) => version.split('.').map(Number) as [number, number, number]

if (import.meta.main) {
  process.exitCode = await release.release(
    process.argv.slice(2),
    ghOf,
    release.gitOf('.'),
    console.log,
    PROJECT,
    '.',
    release.confirmOf(),
    { ask: release.askOf() }
  )
}
