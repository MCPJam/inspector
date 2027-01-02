#!/usr/bin/env node
/**
 * The rule inventory: every sentence of the pinned spec text that uses a BCP 14
 * keyword (MUST, SHOULD, MAY and their variants, in capitals), with a stable ID.
 * It is the denominator a coverage claim is made against, so it is generated
 * from the text rather than written by hand, and CI fails when it drifts from
 * the pinned text.
 *
 *   node scripts/inventory.mjs --specs <dir> --write    regenerate inventory/
 *   node scripts/inventory.mjs --specs <dir> --check    fail on any drift
 *   node scripts/inventory.mjs --summary                coverage by source, offline
 *
 * `<dir>` holds each locked repository at `<dir>/<owner>/<name>`: the layout
 * mcpjam-backend's `npm run specs` unpacks into `vendor/specs`, or a git
 * checkout per repository. Either way the commit must be the one
 * `sources.lock.json` names.
 *
 * `--check` also checks every Lean table's quoted excerpts: each must cite a
 * locked commit, and its lines must hash to the recorded digest.
 *
 * Run from `sdk/verification`. Node built-ins only, so CI needs no install.
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL("..", import.meta.url));
const LOCK = JSON.parse(readFileSync(join(HERE, "sources.lock.json"), "utf8"));
const OUT = join(HERE, "inventory");
const FIXTURES = join(HERE, "fixtures");
const GENERATED_BY =
  "sdk/verification/scripts/inventory.mjs from sources.lock.json";

const KEYWORD =
  /\b(MUST NOT|MUST|REQUIRED|SHALL NOT|SHALL|SHOULD NOT|SHOULD|NOT RECOMMENDED|RECOMMENDED|MAY|OPTIONAL)\b/g;
const LEVEL = {
  "MUST NOT": "must",
  MUST: "must",
  REQUIRED: "must",
  "SHALL NOT": "must",
  SHALL: "must",
  "SHOULD NOT": "should",
  SHOULD: "should",
  "NOT RECOMMENDED": "should",
  RECOMMENDED: "should",
  MAY: "may",
  OPTIONAL: "may",
};
const LEVEL_RANK = { must: 0, should: 1, may: 2 };

/** Who the words before the first keyword name, last mention wins. A guess for reviewers. */
const SUBJECTS = [
  ["authorization-server", /\bauthorization servers?\b/gi],
  ["resource-server", /\bresource servers?\b/gi],
  ["host", /\bhosts?\b/gi],
  ["client", /\bclients?\b/gi],
  ["server", /\bservers?\b/gi],
];

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

function args() {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--specs");
  return {
    specs: at === -1 ? undefined : argv[at + 1],
    write: argv.includes("--write"),
    check: argv.includes("--check"),
    summary: argv.includes("--summary"),
  };
}

/**
 * The heading's anchor on the spec site: lowercase, markup and most
 * punctuation dropped, spaces to hyphens ("Security & Endpoint" is
 * `#security-&-endpoint` there).
 */
function slugOf(heading) {
  return heading
    .replace(/`/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9 _&-]/g, "")
    .replace(/ /g, "-");
}

/** Inline markup removed, whitespace collapsed: the text a sentence is hashed as. */
function plain(text) {
  return decodeEntities(text)
    .replace(/<[^>]+>/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name) => {
    if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? match;
    const code =
      name[1].toLowerCase() === "x"
        ? parseInt(name.slice(2), 16)
        : parseInt(name.slice(1), 10);
    return String.fromCodePoint(code);
  });
}

/**
 * A TypeScript schema reduced to its doc comments, line for line: comment text
 * stays on its line and everything else becomes blank. `sections[n]` names the
 * declaration a comment on line n documents, as the schema page anchors it
 * (`resource` or `resource-uri`).
 */
function schemaComments(source) {
  const lines = source.split("\n");
  const kept = lines.map(() => "");
  const sections = new Map();
  const anchors = new Set();
  let parent = "";
  let comment = [];
  let inComment = false;
  for (const [index, line] of lines.entries()) {
    const declaration = /^export\s+(?:interface|type|const|enum)\s+(\w+)/.exec(line);
    const member = /^\s+(?:readonly\s+)?["']?([\w$]+)["']?\??\s*:/.exec(line);
    if (inComment || /^\s*\/\*\*/.test(line)) {
      inComment = !line.includes("*/");
      const text = line
        .replace(/^\s*\/\*\*\s?/, "")
        .replace(/\s*\*\/\s*$/, "")
        .replace(/^\s*\*\s?/, "");
      kept[index] = /^\s*@/.test(text) ? "" : text;
      comment.push(index);
      continue;
    }
    if (line.trim() === "") continue;
    const name = declaration
      ? declaration[1].toLowerCase()
      : member && parent
        ? `${parent}-${member[1].toLowerCase()}`
        : parent;
    for (const at of comment) sections.set(at + 1, name);
    comment = [];
    if (declaration || (member && parent)) anchors.add(name);
    if (declaration) parent = declaration[1].toLowerCase();
    else if (/^}/.test(line)) parent = "";
  }
  return { text: kept.join("\n"), sections, anchors: [...anchors] };
}

/**
 * Paragraphs, list items, table rows and headings, each with the line it
 * starts on. Code fences, front matter and HTML comments are skipped.
 */
function blocks(source) {
  const lines = source.split("\n");
  const out = [];
  let current;
  let fence;
  let inComment = false;
  const flush = () => {
    if (current) out.push(current);
    current = undefined;
  };
  let i = 0;
  if (lines[0] === "---") {
    i = lines.indexOf("---", 1) + 1;
  }
  for (; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;
    const fenceMatch = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      if (fenceMatch && fenceMatch[1] === fence) fence = undefined;
      continue;
    }
    if (fenceMatch) {
      flush();
      fence = fenceMatch[1];
      continue;
    }
    if (inComment) {
      if (line.includes("-->")) inComment = false;
      continue;
    }
    if (/^\s*<!--/.test(line)) {
      flush();
      if (!line.includes("-->")) inComment = true;
      continue;
    }
    const body = line.replace(/^\s*(>\s?)+/, "");
    if (body.trim() === "" || /^\s*<\/?[A-Za-z][^>]*>\s*$/.test(body)) {
      flush();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(body);
    if (heading) {
      flush();
      out.push({ kind: "heading", text: heading[2], lines: [lineNo] });
      continue;
    }
    if (/^\s*\|/.test(body)) {
      flush();
      if (!/^\s*\|?\s*:?-{2,}/.test(body)) {
        out.push({ kind: "row", text: body, lines: [lineNo] });
      }
      continue;
    }
    if (/^\s*([-*+]|\d+\.)\s+/.test(body)) {
      flush();
      current = { kind: "text", text: body, lines: [lineNo] };
      continue;
    }
    if (!current) current = { kind: "text", text: body, lines: [] };
    else current.text += `\n${body}`;
    current.lines.push(lineNo);
  }
  flush();
  return out;
}

const ABBREVIATIONS = /\b(e\.g|i\.e|etc|vs|cf)\./g;

/** Sentences of a block, each with the lines it spans. */
function sentences(block) {
  const raw = block.text.replace(ABBREVIATIONS, (m) =>
    m.replace(".", "\u0000")
  );
  const lineAt = [];
  let line = 0;
  for (const ch of raw) {
    lineAt.push(block.lines[line] ?? block.lines.at(-1));
    if (ch === "\n") line += 1;
  }
  const flat = raw.replace(/\n/g, " ");
  const out = [];
  const boundary = /[.!?](?=\s+[A-Z0-9"'(*_`[])/g;
  let start = 0;
  for (const match of flat.matchAll(boundary)) {
    const end = match.index + 1;
    out.push([start, end]);
    start = end;
  }
  out.push([start, flat.length]);
  return out
    .map(([from, to]) => ({
      text: flat.slice(from, to).replace(/\u0000/g, "."),
      lines: [lineAt[from + (flat.slice(from).search(/\S/) || 0)], lineAt[to - 1]],
    }))
    .filter((sentence) => sentence.text.trim() !== "");
}

function subjectGuess(before) {
  let best = { subject: "unclassified", at: -1 };
  for (const [subject, pattern] of SUBJECTS) {
    for (const match of before.matchAll(pattern)) {
      // A longer name ("authorization server") beats "server" at the same spot.
      if (match.index > best.at) best = { subject, at: match.index };
    }
  }
  return best.subject;
}

function rulesOfFile(sourceId, page, raw, isSchema) {
  const rules = [];
  const headings = [];
  let section = "";
  const schema = isSchema ? schemaComments(raw) : undefined;
  const text = schema ? schema.text : raw;
  for (const block of blocks(text)) {
    if (schema) section = schema.sections.get(block.lines[0]) ?? "";
    if (block.kind === "heading" && !schema) {
      section = slugOf(block.text);
      headings.push(section);
      continue;
    }
    for (const sentence of sentences(block)) {
      const words = plain(sentence.text);
      const scan = words.replace(/`[^`]*`/g, " ");
      const keywords = [...scan.matchAll(KEYWORD)].map((m) => m[1]);
      if (keywords.length === 0) continue;
      const first = scan.search(KEYWORD);
      const level = keywords
        .map((keyword) => LEVEL[keyword])
        .sort((a, b) => LEVEL_RANK[a] - LEVEL_RANK[b])[0];
      rules.push({
        page,
        lines:
          sentence.lines[0] === sentence.lines[1]
            ? `${sentence.lines[0]}`
            : `${sentence.lines[0]}-${sentence.lines[1]}`,
        section,
        level,
        keywords: [...new Set(keywords)],
        subjectGuess: subjectGuess(scan.slice(0, first)),
        sha256: sha256(words),
        text: words,
      });
    }
  }
  const seen = new Map();
  for (const rule of rules) {
    const base = `${sourceId}/${rule.page}:${rule.sha256.slice(0, 8)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    rule.id = n === 1 ? base : `${base}-${n}`;
  }
  return { rules, headings: schema ? schema.anchors : headings };
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? walk(join(dir, entry.name))
        : [join(dir, entry.name)]
    )
    .sort();
}

function sourceFiles(repoDir, source) {
  if (source.files) return source.files;
  return [
    ...walk(join(repoDir, source.root))
      .filter(
        (path) =>
          /\.mdx?$/.test(path) &&
          !path.endsWith("changelog.mdx") &&
          !path.endsWith("schema.mdx")
      )
      .map((path) => relative(repoDir, path)),
    ...(source.schema ? [source.schema] : []),
  ];
}

/** The page path a URL or a report names: relative to the root, no extension. */
function pageOf(source, file) {
  if (file === source.schema) return "schema";
  const inRoot = source.root ? relative(source.root, file) : file;
  return inRoot.replace(/\.mdx?$/, "");
}

/** Fails unless the checkout at `repoDir` is the locked commit. */
function assertPinned(specs, source) {
  const repoDir = join(specs, source.repo);
  if (!existsSync(repoDir)) {
    throw new Error(`${source.repo} is missing from ${specs}`);
  }
  const manifest = join(specs, "SOURCES.json");
  let commit;
  if (existsSync(join(repoDir, ".git"))) {
    commit = execFileSync("git", ["-C", repoDir, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
  } else if (existsSync(manifest)) {
    commit = JSON.parse(readFileSync(manifest, "utf8")).repos.find(
      (entry) => entry.repo === source.repo
    )?.commit;
  }
  if (commit !== source.commit) {
    throw new Error(
      `${source.repo} in ${specs} is at ${commit ?? "an unknown commit"}, but sources.lock.json pins ${source.commit}`
    );
  }
  return repoDir;
}

function inventoryOf(specs, source) {
  const repoDir = assertPinned(specs, source);
  const files = [];
  const rules = [];
  for (const file of sourceFiles(repoDir, source)) {
    const text = readFileSync(join(repoDir, file), "utf8");
    const page = pageOf(source, file);
    const found = rulesOfFile(source.id, page, text, file === source.schema);
    files.push({ path: file, page, sha256: sha256(text), headings: found.headings });
    rules.push(...found.rules.map(({ page: _page, ...rule }) => ({ ...rule, file })));
  }
  const { files: _files, root: _root, site: _site, schema: _schema, ...identity } =
    source;
  const header = JSON.stringify(
    { generatedBy: GENERATED_BY, source: identity, files },
    null,
    2
  ).slice(0, -2);
  // One rule per line, so a change upstream reads as a one-line diff.
  const lines = rules.map((rule) =>
    JSON.stringify({
      id: rule.id,
      file: rule.file,
      lines: rule.lines,
      section: rule.section,
      level: rule.level,
      keywords: rule.keywords,
      subjectGuess: rule.subjectGuess,
      text: rule.text,
    })
  );
  return `${header},\n  "rules": [\n    ${lines.join(",\n    ")}\n  ]\n}\n`;
}

/** Every excerpt a Lean table quotes, with the table it came from. */
function leanExcerpts() {
  return readdirSync(FIXTURES)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .flatMap((file) => {
      const table = JSON.parse(readFileSync(join(FIXTURES, file), "utf8"));
      return (table.rules ?? []).map((rule) => ({ table: file, ...rule }));
    });
}

function checkExcerpts(specs) {
  const problems = [];
  for (const excerpt of leanExcerpts()) {
    const pinned = LOCK.sources.find(
      (source) =>
        source.repo === excerpt.repo && source.commit === excerpt.commit
    );
    if (!pinned) {
      problems.push(
        `${excerpt.table} quotes ${excerpt.repo}@${excerpt.commit}, which sources.lock.json does not pin`
      );
      continue;
    }
    const path = join(specs, excerpt.repo, excerpt.path);
    if (!existsSync(path)) {
      problems.push(`${excerpt.table} quotes ${excerpt.path}, which is not in the pinned text`);
      continue;
    }
    const [from, to = from] = excerpt.lines.split("-").map(Number);
    const text = readFileSync(path, "utf8").split("\n").slice(from - 1, to).join("\n");
    if (sha256(text) !== excerpt.excerptSha256) {
      problems.push(
        `${excerpt.table} quotes ${excerpt.path} lines ${excerpt.lines}, which no longer hash to ${excerpt.excerptSha256}`
      );
    }
  }
  return problems;
}

function lineRange(lines) {
  const [from, to = from] = String(lines).split("-").map(Number);
  return [from, to];
}

/** Coverage by source: rules, by level, and how many a Lean model quotes. */
function summary() {
  const excerpts = leanExcerpts();
  const rows = [];
  for (const source of LOCK.sources) {
    const path = join(OUT, `${source.id}.json`);
    if (!existsSync(path)) continue;
    const { rules } = JSON.parse(readFileSync(path, "utf8"));
    const modeled = rules.filter((rule) => {
      const [from, to] = lineRange(rule.lines);
      return excerpts.some((excerpt) => {
        if (excerpt.repo !== source.repo || excerpt.path !== rule.file) return false;
        const [a, b] = lineRange(excerpt.lines);
        return a <= to && from <= b;
      });
    });
    const count = (level) => rules.filter((rule) => rule.level === level).length;
    rows.push(
      `| ${source.id} | ${rules.length} | ${count("must")} | ${count("should")} | ${count("may")} | ${modeled.length} |`
    );
  }
  return [
    "| Source | Rules | MUST | SHOULD | MAY | Quoted by a Lean model |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...rows,
  ].join("\n");
}

function main() {
  const { specs, write, check, summary: wantSummary } = args();
  if (wantSummary) {
    console.log(summary());
    return;
  }
  if (!specs || write === check) {
    console.error(
      "Usage: node scripts/inventory.mjs --specs <dir> (--write | --check) | --summary"
    );
    process.exit(2);
  }
  const problems = [];
  const expected = new Set();
  for (const source of LOCK.sources) {
    const file = `${source.id}.json`;
    expected.add(file);
    const json = inventoryOf(specs, source);
    const path = join(OUT, file);
    if (write) {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(path, json);
    } else if (!existsSync(path)) {
      problems.push(`inventory/${file} is missing`);
    } else if (readFileSync(path, "utf8") !== json) {
      problems.push(`inventory/${file} does not match the pinned text`);
    }
  }
  if (check) {
    for (const file of readdirSync(OUT)) {
      if (file.endsWith(".json") && !expected.has(file)) {
        problems.push(`inventory/${file} has no source in sources.lock.json`);
      }
    }
    problems.push(...checkExcerpts(specs));
  }
  if (problems.length > 0) {
    console.error(
      `${problems.join("\n")}\nRegenerate with --write and review the diff.`
    );
    process.exit(1);
  }
  console.log(
    write
      ? `Wrote ${expected.size} inventory files.`
      : `The inventory and every Lean excerpt match the pinned text.`
  );
  console.log(summary());
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
