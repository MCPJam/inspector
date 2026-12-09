/**
 * Reads `src/driver/exports.list` and compares it with the names the built
 * package exports. Pure functions; `check-exports.ts` does the I/O.
 */

const KEY = /^[^\s:]+:[^\s]+$/;
const CLASSIFICATION =
  /^(?:python|app-internal|deferred \S.*|not-applicable \S.*)$/;

export interface ExportsList {
  /** `subpath:name` to classification. */
  entries: Map<string, string>;
  problems: string[];
}

/** Lines starting with `#` are comments; every other line is an entry. */
export function parseExportsList(text: string): ExportsList {
  const entries = new Map<string, string>();
  const problems: string[] = [];
  let previous: string | undefined;
  text.split("\n").forEach((line, index) => {
    const at = `exports.list:${index + 1}`;
    if (line === "" || line.startsWith("#")) return;
    const parts = line.split("\t");
    const [key, classification] = parts;
    if (parts.length !== 2 || !KEY.test(key) || !classification) {
      problems.push(
        `${at}: expected "<subpath>:<name><TAB><classification>", got "${line}".`
      );
      return;
    }
    if (!CLASSIFICATION.test(classification)) {
      problems.push(
        `${at}: "${classification}" isn't python, app-internal, "deferred <task>" or "not-applicable <reason>".`
      );
    }
    if (entries.has(key)) problems.push(`${at}: ${key} is listed twice.`);
    if (previous !== undefined && key < previous) {
      problems.push(
        `${at}: ${key} is out of order; it sorts before ${previous}.`
      );
    }
    entries.set(key, classification);
    previous = key;
  });
  return { entries, problems };
}

/** `runtime` maps each subpath (`.` for the root) to its export names. */
export function compareExports(
  runtime: ReadonlyMap<string, readonly string[]>,
  entries: ReadonlyMap<string, string>
): { unclassified: string[]; stale: string[] } {
  const actual = new Set(
    [...runtime].flatMap(([subpath, names]) =>
      names.map((name) => `${subpath}:${name}`)
    )
  );
  return {
    unclassified: [...actual].filter((key) => !entries.has(key)).sort(),
    stale: [...entries.keys()].filter((key) => !actual.has(key)).sort(),
  };
}

/** Each `python` class needs a member table in `members.ts`, and only those. */
export function compareMemberTables(
  pythonClasses: readonly string[],
  tables: readonly string[]
): string[] {
  const classes = new Set(pythonClasses);
  return [
    ...pythonClasses
      .filter((name) => !tables.includes(name))
      .map(
        (name) =>
          `${name} is classified python but has no member table in src/driver/members.ts.`
      ),
    ...tables
      .filter((name) => !classes.has(name))
      .map(
        (name) =>
          `src/driver/members.ts has a table for ${name}, which exports.list doesn't classify as a python class.`
      ),
  ];
}

/** Markdown for the CI job summary. Deferred items never fail the check. */
export function deferredSummary(deferred: readonly string[]): string {
  if (deferred.length === 0) {
    return "### Python parity\n\nNothing is deferred.\n";
  }
  return [
    "### Python parity",
    "",
    `${deferred.length} deferred items hold the next Python minor or major release, and GA, until Python covers them.`,
    "",
    "<details><summary>Deferred items</summary>",
    "",
    ...deferred.map((item) => `- \`${item}\``),
    "",
    "</details>",
    "",
  ].join("\n");
}

type MemberTables = Record<
  string,
  { instance: Record<string, string>; static: Record<string, string> }
>;

/**
 * Every `deferred` export and member, as `name (classification)`. The CI
 * summary lists them, and the release preflight holds a Python minor or
 * major while any remain (plan v0.4, step 19).
 */
export function deferredItems(
  list: ExportsList,
  members: MemberTables
): string[] {
  const deferred = (value: string) => value.startsWith("deferred ");
  return [
    ...[...list.entries]
      .filter(([, value]) => deferred(value))
      .map(([key, value]) => `${key} (${value})`),
    ...Object.entries(members).flatMap(([name, table]) =>
      [
        ...Object.entries(table.instance).map(
          ([member, value]) => [`${name}#${member}`, value] as const
        ),
        ...Object.entries(table.static).map(
          ([member, value]) => [`${name}.${member}`, value] as const
        ),
      ]
        .filter(([, value]) => deferred(value))
        .map(([member, value]) => `${member} (${value})`)
    ),
  ];
}
