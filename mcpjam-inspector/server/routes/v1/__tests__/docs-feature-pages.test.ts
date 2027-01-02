import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, resolve } from "node:path";
import { PLATFORM_FEATURE_KEYS } from "@mcpjam/sdk/platform";

// A docs page about a beta names it with `feature:` in its frontmatter and must
// be a Mintlify hidden page: out of navigation, search and the sitemap, read
// only by those given the link. See "Public docs are the one surface a feature
// flag cannot gate" in docs/README.md.

const here = dirname(fileURLToPath(import.meta.url));
const docsDir = resolve(here, "../../../../../docs");

function pagesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return pagesUnder(path);
    return entry.name.endsWith(".mdx") ? [path] : [];
  });
}

/** The page's top-level frontmatter keys, as raw strings. */
function frontmatter(text: string): Record<string, string> {
  if (!text.startsWith("---\n")) return {};
  const end = text.indexOf("\n---", 4);
  if (end === -1) return {};
  const fields: Record<string, string> = {};
  for (const line of text.slice(4, end).split("\n")) {
    const match = /^([A-Za-z][\w-]*):\s*(.*?)\s*$/.exec(line);
    if (match) fields[match[1]!] = match[2]!.replace(/^["']|["']$/g, "");
  }
  return fields;
}

const betaPages = pagesUnder(docsDir)
  .map((path) => ({
    page: relative(docsDir, path),
    fields: frontmatter(readFileSync(path, "utf8")),
  }))
  .filter(({ fields }) => fields.feature !== undefined);

describe("docs pages about a beta", () => {
  it("are hidden, and never made searchable", () => {
    const listed = betaPages
      .filter(
        ({ fields }) =>
          fields.hidden !== "true" || fields.searchable === "true",
      )
      .map(({ page }) => page);
    expect(listed).toEqual([]);
  });

  it("name a beta the SDK still knows, so shipping it lists the page", () => {
    const known = new Set<string>(PLATFORM_FEATURE_KEYS);
    const unknown = betaPages
      .filter(({ fields }) => !known.has(fields.feature!))
      .map(({ page, fields }) => `${page}: ${fields.feature}`);
    expect(unknown).toEqual([]);
  });

  it("stay out of search engines site-wide", () => {
    const docsJson = JSON.parse(
      readFileSync(join(docsDir, "docs.json"), "utf8"),
    ) as { seo?: { indexing?: string } };
    expect(docsJson.seo?.indexing).not.toBe("all");
  });

  it("reads frontmatter the way the checks above rely on", () => {
    expect(
      frontmatter(
        '---\ntitle: "Mocks"\nfeature: mock-servers\nhidden: true\n---\n',
      ),
    ).toEqual({ title: "Mocks", feature: "mock-servers", hidden: "true" });
    expect(frontmatter("# No frontmatter\n")).toEqual({});
  });
});
