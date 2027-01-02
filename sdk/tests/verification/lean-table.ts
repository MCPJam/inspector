/**
 * Reads the fixture tables Lean checked (`sdk/verification/fixtures/*.json`,
 * written by `lake exe export-fixtures --write`). Every table starts with the
 * same header; each rule's replay test adds the schema of its own fixtures.
 */

import { readFileSync } from "node:fs";
import { z } from "zod";

/** Where a rule's text is pinned in the backend's `npm run specs` snapshot. */
export const RuleSource = z.object({
  repo: z.string(),
  commit: z.string(),
  path: z.string(),
  lines: z.string(),
  excerptSha256: z.string(),
});

/** The fields every table starts with. */
export const tableHeader = {
  generatedBy: z.string(),
  check: z.string(),
  rules: z.array(RuleSource).min(1),
};

/** A verdict as `verdict()` in the conformance tests spells it. */
export const Verdict = z.enum([
  "passed",
  "failed",
  "could-not-run",
  "not-applicable",
]);

/** Read and validate `sdk/verification/fixtures/<file>` against `schema`. */
export function loadFixtureTable<T>(file: string, schema: z.ZodType<T>): T {
  const url = new URL(`../../verification/fixtures/${file}`, import.meta.url);
  return schema.parse(JSON.parse(readFileSync(url, "utf8")));
}
