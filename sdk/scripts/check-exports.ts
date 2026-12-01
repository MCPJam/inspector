/**
 * Fails when a runtime export of the built package has no line in
 * `src/driver/exports.list`, when a line names an export that's gone, or when
 * a class classified `python` has no member table in `src/driver/members.ts`.
 * Lists deferred items in the CI job summary without failing.
 *
 * Run after `npm run build`: `npm run exports:check`.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { memberClassifications } from "../src/driver/members.js";
import {
  compareExports,
  compareMemberTables,
  deferredSummary,
  parseExportsList,
} from "./export-classification.js";

const sdk = join(dirname(fileURLToPath(import.meta.url)), "..");
const listPath = join(sdk, "src/driver/exports.list");

type ExportTarget = string | { import?: string; default?: string };

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function isClass(value: unknown): boolean {
  return (
    typeof value === "function" &&
    /^class\b/.test(Function.prototype.toString.call(value))
  );
}

async function loadRuntime(): Promise<{
  names: Map<string, string[]>;
  classes: Set<string>;
}> {
  const pkg = JSON.parse(readFileSync(join(sdk, "package.json"), "utf8")) as {
    exports: Record<string, ExportTarget>;
  };
  const names = new Map<string, string[]>();
  const classes = new Set<string>();
  for (const [key, target] of Object.entries(pkg.exports)) {
    const file =
      typeof target === "string" ? target : (target.import ?? target.default);
    if (!file?.endsWith(".js")) continue;
    const path = join(sdk, file);
    if (!existsSync(path)) {
      throw new Error(
        `${file} doesn't exist. Build the SDK first: npm run build -w @mcpjam/sdk`
      );
    }
    const subpath = key === "." ? "." : key.slice(2);
    const module = (await import(pathToFileURL(path).href)) as Record<
      string,
      unknown
    >;
    names.set(subpath, Object.keys(module));
    for (const [name, value] of Object.entries(module)) {
      if (isClass(value)) classes.add(`${subpath}:${name}`);
    }
  }
  return { names, classes };
}

const runtime = await loadRuntime();
const list = parseExportsList(readFileSync(listPath, "utf8"));
const { unclassified, stale } = compareExports(runtime.names, list.entries);

const pythonClasses = [...list.entries]
  .filter(([key, value]) => value === "python" && runtime.classes.has(key))
  .map(([key]) => key.slice(key.indexOf(":") + 1));
const problems = [
  ...list.problems,
  ...compareMemberTables(pythonClasses, Object.keys(memberClassifications)),
];

if (unclassified.length > 0) {
  problems.push(
    [
      `${count(unclassified.length, "export has", "exports have")} no line in src/driver/exports.list. Add one per export, keeping the file sorted, classified as python, "deferred <task>", "not-applicable <reason>" or app-internal:`,
      ...unclassified.map((key) => `  ${key}`),
    ].join("\n")
  );
}
if (stale.length > 0) {
  problems.push(
    [
      `${count(stale.length, "line", "lines")} in src/driver/exports.list ${stale.length === 1 ? "names an export" : "name exports"} the package no longer has. Remove them:`,
      ...stale.map((key) => `  ${key}`),
    ].join("\n")
  );
}

const deferred = [
  ...[...list.entries]
    .filter(([, value]) => value.startsWith("deferred "))
    .map(([key, value]) => `${key} (${value})`),
  ...Object.entries(memberClassifications).flatMap(([name, table]) =>
    [
      ...Object.entries(table.instance).map(
        ([member, value]) => [`${name}#${member}`, value] as const
      ),
      ...Object.entries(table.static).map(
        ([member, value]) => [`${name}.${member}`, value] as const
      ),
    ]
      .filter(([, value]) => value.startsWith("deferred "))
      .map(([member, value]) => `${member} (${value})`)
  ),
];
const summary = deferredSummary(deferred);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}
console.log(
  `exports.list: ${list.entries.size} exports classified; ${deferred.length} deferred items (exports and members).`
);

if (problems.length > 0) {
  console.error(problems.join("\n\n"));
  process.exit(1);
}
