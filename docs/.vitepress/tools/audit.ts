/**
 * What `mise audit --json` prints for the tools it was given, trimmed to the
 * fields read.
 */
interface Audit {
  unchecked       : { tool: string, version: string }[]
  vulnerabilities : { aliases: string[], id: string, summary: string, tool: string, version: string }[]
}

/**
 * The first word of each line of a list that opens each line on a name and
 * continues on its reason, as `AUDIT_IGNORE` and `AUDIT_UNCHECKED` set it out.
 */
const namesOf = (list = '') => new Set(list.split('\n').map(line => line.split(/\s/, 1)[0]).filter(Boolean))

/**
 * Returns each advisory in `audit` that `ignore` lists neither by its ID nor by
 * an alias, and each tool it lists as not checked that `unchecked` does not
 * name.
 */
export const findingsOf = (audit: Audit, ignore?: string, unchecked?: string): string[] => {
  const ignored = namesOf(ignore)
  const named   = namesOf(unchecked)
  return [
    ...audit.vulnerabilities
      .filter(({ aliases, id }) => ![id, ...aliases].some(name => ignored.has(name)))
      .map(({ id, summary, tool, version }) =>
        `${tool}@${version} has the advisory ${id}, ${summary}, so lift the tool or list the advisory in AUDIT_IGNORE beside its reason`),
    ...audit.unchecked
      .filter(({ tool }) => !named.has(tool))
      .map(({ tool, version }) => `${tool}@${version} is a tool the audit cannot check, so list it in AUDIT_UNCHECKED beside its reason`)
  ]
}

if (import.meta.main) {
  const findings = findingsOf(await Bun.stdin.json(), process.env.AUDIT_IGNORE, process.env.AUDIT_UNCHECKED)
  for (const finding of findings) console.error(`lock:audit found ${finding}`)
  process.exitCode = findings.length && 1
}
