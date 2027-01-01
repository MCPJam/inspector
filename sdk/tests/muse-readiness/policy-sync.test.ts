/**
 * The saved hashes have to be readable in whichever key style the manifest is
 * written in. A reader that misses them reports every page as never
 * snapshotted, which hides whether a page actually changed.
 *
 * Pages are made up and `fetch` is stubbed: nothing here reaches a publisher.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A maintenance script in plain JS. Imported through a variable so that the
// signatures used here are stated once, below.
const here = dirname(fileURLToPath(import.meta.url));
const SYNC_MODULE = pathToFileURL(
  join(here, "../../../scripts/lib/policy-manifest-sync.mjs"),
).href;
const {
  extractText,
  hashPolicyText,
  readRecordedRevisions,
  syncPolicyManifest,
} =
  (await import(SYNC_MODULE)) as {
    extractText: (html: string) => string;
    hashPolicyText: (text: string) => string;
    readRecordedRevisions: (
      source: string,
      begin: string,
      end: string,
    ) => { recorded: Record<string, string> };
    syncPolicyManifest: (options: {
      manifestPath: string;
      begin: string;
      end: string;
      revisionsDeclaration: string;
      pages: { page: string; url: string }[];
      checkOnly: boolean;
      syncCommand: string;
    }) => Promise<number>;
  };

const BEGIN = "// BEGIN GENERATED — sync via `npm run muse-policy:sync`";
const END = "// END GENERATED";

const recordedIn = (source: string): Record<string, string> =>
  readRecordedRevisions(source, BEGIN, END).recorded;

const page = (words: string): string => `<html><body>${words}</body></html>`;
const SAVED = page("Made-up connector rules.");
const SAVED_HASH = hashPolicyText(extractText(SAVED));

const manifest = (entries: string): string =>
  `${BEGIN}\nconst PAGE_REVISIONS: Partial<Record<Page, string>> = {\n${entries}\n};\n${END}\n`;

describe("reading the saved hashes", () => {
  it("recovers both hashes from the committed Muse manifest", () => {
    const source = readFileSync(
      join(here, "../../src/muse-readiness/manifest.ts"),
      "utf8",
    );

    expect(recordedIn(source)).toEqual({
      docs: expect.stringMatching(/^[0-9a-f]{32}$/),
      terms: expect.stringMatching(/^[0-9a-f]{32}$/),
    });
  });

  it("reads quoted, unquoted and slashed keys in one block", () => {
    expect(
      recordedIn(
        manifest(`  docs: "a1",\n  "terms": "b2",\n  "build/skills": "c3",`),
      ),
    ).toEqual({ docs: "a1", terms: "b2", "build/skills": "c3" });
    expect(recordedIn(manifest(`docs: "a1", terms: "b2"`))).toEqual({
      docs: "a1",
      terms: "b2",
    });
  });
});

describe.each([
  { style: "unquoted", name: "docs", key: "docs" },
  { style: "quoted", name: "docs", key: `"docs"` },
  { style: "slashed", name: "build/skills", key: `"build/skills"` },
])("--check with a $style key", ({ name, key }) => {
  let dir: string;
  let manifestPath: string;
  let errors: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "policy-sync-"));
    manifestPath = join(dir, "manifest.ts");
    errors = [];
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation((message) => {
      errors.push(String(message));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });

  const check = async (entries: string, response: Response) => {
    const source = manifest(entries);
    writeFileSync(manifestPath, source);
    vi.stubGlobal("fetch", async () => response);
    const code = await syncPolicyManifest({
      manifestPath,
      begin: BEGIN,
      end: END,
      revisionsDeclaration: "const PAGE_REVISIONS = ",
      pages: [{ page: name, url: "https://policy.invalid/page" }],
      checkOnly: true,
      syncCommand: "npm run example:sync",
    });
    expect(readFileSync(manifestPath, "utf8")).toBe(source);
    return { code, output: errors.join("\n") };
  };

  const saved = `  ${key}: "${SAVED_HASH}",`;

  it("passes an unchanged page", async () => {
    expect(await check(saved, new Response(SAVED))).toEqual({
      code: 0,
      output: "",
    });
  });

  it("reports a changed page as drift", async () => {
    const { code, output } = await check(
      saved,
      new Response(page("Made-up rules, revised.")),
    );

    expect(code).toBe(1);
    expect(output).toContain(`DRIFT: ${name}`);
    expect(output).not.toContain("NOT SNAPSHOTTED");
  });

  it("fails a page with no saved hash", async () => {
    const { code, output } = await check("", new Response(SAVED));

    expect(code).toBe(1);
    expect(output).toContain("NOT SNAPSHOTTED: 1 page(s)");
    expect(output).not.toContain("DRIFT");
  });

  it("fails when the page cannot be fetched", async () => {
    const { code, output } = await check(
      saved,
      new Response("gone", { status: 404 }),
    );

    expect(code).toBe(1);
    expect(output).toContain(`FAIL  ${name}`);
  });
});
