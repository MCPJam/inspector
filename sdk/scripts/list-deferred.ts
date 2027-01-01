/**
 * Writes the deferred parity items as a JSON array, for the release
 * preflight's Python hold. Unlike `check-exports.ts`, it needs no SDK build.
 *
 *   tsx scripts/list-deferred.ts <out.json>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { memberClassifications } from "../src/driver/members.js";
import { deferredItems, parseExportsList } from "./export-classification.js";

const sdk = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.argv[2];
if (!out) throw new Error("Usage: tsx scripts/list-deferred.ts <out.json>");
const list = parseExportsList(
  readFileSync(join(sdk, "src/driver/exports.list"), "utf8")
);
const deferred = deferredItems(list, memberClassifications);
writeFileSync(out, `${JSON.stringify(deferred, null, 2)}\n`);
console.log(`${deferred.length} deferred items.`);
