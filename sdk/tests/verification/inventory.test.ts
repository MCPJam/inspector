/**
 * The rule inventory (`sdk/verification/inventory/`), checked offline.
 * `scripts/inventory.mjs --check` is what ties it to the pinned spec text; this
 * file checks what can be checked without that text: the inventory names the
 * locked sources, its rule ids are unique, every Lean model quotes inventoried
 * text, and every spec link `conformance-sources.ts` gives a check points at a
 * page and heading the pinned text has.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CONFORMANCE_CHECK_SOURCES,
  type ConformanceCheckSource,
} from "../../src/conformance-sources.js";
import { RuleSource } from "./lean-table.js";

const ROOT = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../verification"
);

const LockSource = z.object({
  id: z.string(),
  family: z.string(),
  revision: z.string(),
  repo: z.string(),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  root: z.string().optional(),
  site: z.string().optional(),
  schema: z.string().optional(),
  files: z.array(z.string()).optional(),
});
const lock = z
  .object({ sources: z.array(LockSource).min(1) })
  .parse(JSON.parse(readFileSync(join(ROOT, "sources.lock.json"), "utf8")));

const Inventory = z.object({
  generatedBy: z.string(),
  source: z.object({
    id: z.string(),
    family: z.string(),
    revision: z.string(),
    repo: z.string(),
    commit: z.string(),
  }),
  files: z.array(
    z.object({
      path: z.string(),
      page: z.string(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      headings: z.array(z.string()),
    })
  ),
  rules: z.array(
    z.object({
      id: z.string(),
      file: z.string(),
      lines: z.string().regex(/^\d+(-\d+)?$/),
      section: z.string(),
      level: z.enum(["must", "should", "may"]),
      keywords: z.array(z.string()).min(1),
      subjectGuess: z.enum([
        "server",
        "client",
        "host",
        "authorization-server",
        "resource-server",
        "unclassified",
      ]),
      text: z.string().min(1),
    })
  ),
});
type Inventory = z.infer<typeof Inventory>;

const inventories: Inventory[] = readdirSync(join(ROOT, "inventory"))
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) =>
    Inventory.parse(
      JSON.parse(readFileSync(join(ROOT, "inventory", file), "utf8"))
    )
  );

const excerpts = readdirSync(join(ROOT, "fixtures"))
  .filter((file) => file.endsWith(".json"))
  .sort()
  .flatMap((file) =>
    z
      .object({ rules: z.array(RuleSource) })
      .parse(JSON.parse(readFileSync(join(ROOT, "fixtures", file), "utf8")))
      .rules.map((rule) => ({ table: file, ...rule }))
  );

/**
 * Excerpts that quote text with no rule in it, and why that is right. Every
 * other Lean excerpt must overlap at least one inventoried rule. A key names a
 * table and a file, or one excerpt of it when the lines follow: then the
 * table's other excerpts still have to quote rules.
 */
const CONTEXT_EXCERPTS: Record<string, string> = {
  "check-eras.json changelog.mdx":
    "Says which revision added or removed a feature; the model is about which checks apply, not a rule.",
  "task-lifecycle.json tasks.md":
    "The 2026-07-28 Tasks diagram, which states no MUST; TaskLifecycle.lean records this gap (TASK-A1).",
  "events-1.json events.mdx 358":
    "Says that only `notifications/events/terminated` ends a push subscription, which is what the check looks for.",
  "events-3.json events.mdx 678":
    "Defines `cursor: null` as start from now, which line 680 makes a missing cursor mean too.",
  "events-6.json events.mdx 784":
    "The error table: `InvalidParams` is -32602, the code line 447 names for a bad secret.",
  "events-8.json events.mdx 786":
    "The error table: `Forbidden` is -32024, the code line 477 names for a caller with no login.",
  "events-9.json events.mdx 784":
    "The error table: `InvalidParams` is -32602, the code line 622 names for a callback URL that is not https.",
  "events-setup.json events.mdx 21":
    "Defines the extension for 2026-07-28 and later; the setup gate skips older revisions.",
  "events-setup.json events.mdx 165":
    "Defines `delivery`, and that no mode is mandatory; the gate needs a type in a mode the check can use.",
};

function range(lines: string): [number, number] {
  const [from, to] = lines.split("-").map(Number);
  return [from ?? 0, to ?? from ?? 0];
}

describe("the rule inventory", () => {
  it("has one file per locked source, at the locked commit", () => {
    expect(inventories.map((entry) => entry.source.id).sort()).toEqual(
      lock.sources.map((source) => source.id).sort()
    );
    for (const entry of inventories) {
      const locked = lock.sources.find((s) => s.id === entry.source.id);
      expect(entry.source).toEqual({
        id: locked?.id,
        family: locked?.family,
        revision: locked?.revision,
        repo: locked?.repo,
        commit: locked?.commit,
      });
    }
  });

  it("gives every rule a unique id, in a file it scanned", () => {
    const ids = inventories.flatMap((entry) => entry.rules.map((r) => r.id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of inventories) {
      const files = new Set(entry.files.map((file) => file.path));
      for (const rule of entry.rules) expect(files).toContain(rule.file);
    }
  });

  it("covers the four core revisions MCPJam grades", () => {
    const core = inventories.filter((entry) => entry.source.family === "core");
    expect(core.map((entry) => entry.source.revision)).toEqual([
      "2025-03-26",
      "2025-06-18",
      "2025-11-25",
      "2026-07-28",
    ]);
    for (const entry of core) expect(entry.rules.length).toBeGreaterThan(200);
  });
});

describe("Lean models quote inventoried text", () => {
  it.each(excerpts)(
    "$table quotes $path lines $lines at a locked commit, on a rule",
    (excerpt) => {
      const source = inventories.find(
        (entry) =>
          entry.source.repo === excerpt.repo &&
          entry.source.commit === excerpt.commit &&
          entry.files.some((file) => file.path === excerpt.path)
      );
      const key = `${excerpt.table} ${excerpt.path.split("/").at(-1)}`;
      if (
        CONTEXT_EXCERPTS[key] ??
        CONTEXT_EXCERPTS[`${key} ${excerpt.lines}`]
      ) {
        expect(
          lock.sources.some(
            (s) => s.repo === excerpt.repo && s.commit === excerpt.commit
          )
        ).toBe(true);
        return;
      }
      expect(
        source,
        `${excerpt.path} is not in a locked, scanned source`
      ).toBeDefined();
      const [a, b] = range(excerpt.lines);
      const quoted = (source?.rules ?? []).filter((rule) => {
        const [from, to] = range(rule.lines);
        return rule.file === excerpt.path && from <= b && a <= to;
      });
      expect(quoted.length).toBeGreaterThan(0);
    }
  );
});

/** The inventoried page and heading a spec link points at, or why it can't. */
function resolve(url: string): string | undefined {
  const site =
    /^https:\/\/modelcontextprotocol\.io\/specification\/([^/#]+)\/?([^#]*)(?:#(.*))?$/.exec(
      url
    );
  const github =
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/[^/]+\/([^#]+)(?:#(.*))?$/.exec(
      url
    );
  let entry: Inventory | undefined;
  let pages: string[];
  let anchor: string | undefined;
  if (site) {
    entry = inventories.find(
      (inv) => inv.source.family === "core" && inv.source.revision === site[1]
    );
    const path = (site[2] ?? "").replace(/\/$/, "");
    pages = path === "" ? ["index"] : [path, `${path}/index`];
    anchor = site[3];
  } else if (github) {
    entry = inventories.find(
      (inv) =>
        inv.source.repo === github[1] &&
        inv.files.some((file) => file.path === github[2])
    );
    pages = [(github[2] ?? "").replace(/\.mdx?$/, "")];
    anchor = github[3];
  } else {
    return undefined;
  }
  if (!entry) return `${url}: no locked source has this page`;
  const file = entry.files.find((f) => pages.includes(f.page));
  if (!file) return `${url}: ${entry.source.id} has no page ${pages[0]}`;
  if (
    anchor !== undefined &&
    !file.headings.includes(decodeURIComponent(anchor))
  ) {
    return `${url}: ${file.path} has no heading #${anchor}`;
  }
  return undefined;
}

function linksOf(source: ConformanceCheckSource): string[] {
  return [
    ...(source.legacy ? [source.legacy] : []),
    ...(source.modern ? [source.modern] : []),
    ...Object.values(source.byVersion ?? {}),
  ];
}

describe("conformance-sources.ts against the pinned text", () => {
  it("links every check to a page and heading the pinned spec has", () => {
    const problems = Object.entries(CONFORMANCE_CHECK_SOURCES).flatMap(
      ([id, source]) =>
        source === null
          ? []
          : linksOf(source).flatMap((url) => {
              const problem = resolve(url);
              return problem ? [`${id}: ${problem}`] : [];
            })
    );
    expect(problems).toEqual([]);
  });
});
