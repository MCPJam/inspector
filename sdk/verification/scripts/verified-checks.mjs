#!/usr/bin/env node
/**
 * The list of Lean-verified checks the SDK ships
 * (`sdk/src/conformance-verified-checks.json`), built from the fixture tables
 * the Lean models export and the rule inventory.
 *
 *   node scripts/verified-checks.mjs --write   regenerate the list
 *   node scripts/verified-checks.mjs --check   fail when it is stale
 *
 * A table counts when it grades a check or an advice item the SDK runs. The
 * applicability table (`check-eras.json`) and client rules (`request-ids.json`)
 * verify other things and are left out.
 *
 * Run from `sdk/verification`. Node built-ins only.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL("..", import.meta.url));
const FIXTURES = join(HERE, "fixtures");
const INVENTORY = join(HERE, "inventory");
const MODELS = join(HERE, "Conformance");
const OUT = join(HERE, "..", "src", "conformance-verified-checks.json");

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

function range(lines) {
  const [from, to = from] = String(lines).split("-").map(Number);
  return [from, to];
}

/** The Lean module whose `table` writes `file`. */
function modelOf(file) {
  const module = readdirSync(MODELS)
    .filter((name) => name.endsWith(".lean"))
    .find((name) =>
      readFileSync(join(MODELS, name), "utf8").includes(`file := "${file}"`)
    );
  if (!module) throw new Error(`No module in Conformance/ writes ${file}`);
  return `sdk/verification/Conformance/${module}`;
}

/** Inventory ids of the rules an excerpt's lines overlap. */
function rulesQuoted(excerpts, inventories) {
  const ids = new Set();
  for (const excerpt of excerpts) {
    const [a, b] = range(excerpt.lines);
    for (const inventory of inventories) {
      if (
        inventory.source.repo !== excerpt.repo ||
        inventory.source.commit !== excerpt.commit
      ) {
        continue;
      }
      for (const rule of inventory.rules) {
        const [from, to] = range(rule.lines);
        if (rule.file === excerpt.path && from <= b && a <= to) ids.add(rule.id);
      }
    }
  }
  return [...ids].sort();
}

/** The SDK's list, as the JSON text it is committed as. */
function render() {
  const inventories = existsSync(INVENTORY)
    ? readdirSync(INVENTORY)
        .filter((file) => file.endsWith(".json"))
        .map((file) => JSON.parse(readFileSync(join(INVENTORY, file), "utf8")))
    : [];
  const checks = readdirSync(FIXTURES)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .flatMap((file) => {
      const text = readFileSync(join(FIXTURES, file), "utf8");
      const table = JSON.parse(text);
      // Only tables that grade something the SDK runs, named by its id.
      if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)+$/.test(table.check)) return [];
      const fixtures = table.fixtures ?? [];
      return [
        {
          checkId: table.check,
          advice: table.check.startsWith("readiness-"),
          model: modelOf(file),
          table: `sdk/verification/fixtures/${file}`,
          tableSha256: sha256(text),
          fixtures: fixtures.length,
          contested: fixtures.filter((fixture) => fixture.contested === true)
            .length,
          ...(table.awaitingRuling?.id
            ? { awaitingRuling: table.awaitingRuling.id }
            : {}),
          rules: rulesQuoted(table.rules ?? [], inventories),
        },
      ];
    })
    .sort((a, b) => a.checkId.localeCompare(b.checkId));
  return `${JSON.stringify({ checks }, null, 2)}\n`;
}

function main() {
  const mode = process.argv[2];
  if (mode !== "--write" && mode !== "--check") {
    console.error("Usage: node scripts/verified-checks.mjs --write | --check");
    process.exit(2);
  }
  const json = render();
  if (mode === "--write") {
    writeFileSync(OUT, json);
    console.log(`Wrote ${JSON.parse(json).checks.length} verified checks.`);
    return;
  }
  if (!existsSync(OUT) || readFileSync(OUT, "utf8") !== json) {
    console.error(
      "sdk/src/conformance-verified-checks.json is stale. Regenerate with node scripts/verified-checks.mjs --write."
    );
    process.exit(1);
  }
  console.log("The verified-checks list matches the fixture tables.");
}

main();
