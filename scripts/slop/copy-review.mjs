#!/usr/bin/env node
/**
 * Claude review of the user-facing copy a PR adds.
 *
 * `rules.mjs` catches dashes, filler and vague errors by regex. Tone, a
 * missing next step and over-explaining need a reader, so:
 *
 *   1. `ui-strings.mjs` lists the copy the change added: strings in the
 *      working tree that were not at `--base`, by file and line.
 *   2. Claude Haiku 5.5 names the pattern in each string that has one,
 *      against `.agents/skills/ui-copy/SKILL.md`, the rubric Claude Code,
 *      Codex and Cursor load as the `ui-copy` skill.
 *   3. Claude Sonnet 5.5 rewrites only the flagged strings.
 *   4. The rewrites go on the PR as one-click suggestions, and the check
 *      fails unless the `slop-waiver` label is set.
 *
 * CI runs this file from the base branch, not from the PR, because the step
 * holds the API key and a PR-write token. The PR's tree is data: its strings
 * are read, nothing in it is imported. The rubric comes from the same trusted
 * checkout as this script.
 *
 *   node scripts/slop/copy-review.mjs --base HEAD^1
 *   node scripts/slop/copy-review.mjs --dry-run      # print, post nothing
 *
 * Env: ANTHROPIC_API_KEY; GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER and
 * HEAD_SHA to post; SLOP_WAIVER=true to report and pass.
 *
 * Plain `fetch`, no SDK: this runs in CI without `npm ci`, like the ratchet.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WORKTREE, changedPaths } from "./ratchet.mjs";
import { addedCopy, isUiFile } from "./ui-strings.mjs";

export const MODELS = {
  classify: { id: "claude-haiku-5-5", input: 0.1, output: 0.5 },
  rewrite: { id: "claude-sonnet-5-5", input: 2, output: 10 },
};

/** Beside this script, not in the working tree: the reviewed PR may differ. */
const RUBRIC_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../../.agents/skills/ui-copy/SKILL.md");
const CATALOG_PATH = /^sdk\/src\/error-describer\/(?:[\w-]+-)?catalog\.ts$/;
/** Strings per classification request. Every string is reviewed; this only splits the calls. */
export const BATCH = 150;

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
}

function readAtBase(base, path) {
  try {
    return git(["show", `${base}:${path}`]);
  } catch {
    // Added since the base: nothing to compare with.
    return "";
  }
}

function looksLikeCatalogCopy(text) {
  const trimmed = text.trim();
  // Keys, anchors and severity use lowercase tokens. Titles can be a single
  // word, and explanations can contain punctuation or command examples.
  return /^\p{Lu}/u.test(trimmed) || (/\s/u.test(trimmed) && /\p{L}/u.test(trimmed));
}

function changedLines(base, path) {
  const diff = git(["diff", "--no-ext-diff", "--no-textconv", "--unified=0", base, "--", path]);
  const lines = new Set();
  for (const [, start, count = "1"] of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    for (let line = Number(start); line < Number(start) + Number(count); line += 1) {
      lines.add(line);
    }
  }
  return lines;
}

/** Copy the change added, with the source line each string starts on. */
export function collectAdded(base) {
  const items = [];
  for (const path of changedPaths(base, WORKTREE)) {
    const isCatalog = CATALOG_PATH.test(path);
    if (!isCatalog && !isUiFile(path)) continue;
    if (!existsSync(path)) continue;
    const after = readFileSync(path, "utf8");
    const lines = after.split("\n");
    const options = isCatalog ? {
      isCopy: looksLikeCatalogCopy,
      changedLines: changedLines(base, path),
    } : undefined;
    for (const { line, text } of addedCopy(readAtBase(base, path), after, options)) {
      items.push({ id: items.length + 1, path, line, text, source: lines[line - 1] ?? "" });
    }
  }
  return items;
}

/** The skill body without its front matter: the same text the editors load. */
export function rubric(path = RUBRIC_PATH) {
  return readFileSync(path, "utf8").replace(/^---[\s\S]*?\n---\n/, "");
}

export async function copyRubric() {
  const { errorsSection } = await import("../check-error-rules.mjs");
  const root = resolve(dirname(RUBRIC_PATH), "../../..");
  return [
    rubric(),
    errorsSection(readFileSync(resolve(root, "DESIGN.md"), "utf8")),
  ].join("\n\n");
}

const schema = (properties) => ({
  type: "object",
  properties: {
    items: {
      type: "array",
      items: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
    },
  },
  required: ["items"],
  additionalProperties: false,
});

/** One structured-output call. Returns the parsed JSON and the usage. */
export async function callClaude({ model, system, user, format, effort }, fetchImpl = fetch) {
  const response = await fetchImpl("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY ?? "",
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: model.id,
      max_tokens: 16000,
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: user }],
      output_config: { effort, format: { type: "json_schema", schema: format } },
    }),
  });
  if (!response.ok) {
    throw new Error(`${model.id}: HTTP ${response.status} ${await response.text()}`);
  }
  const message = await response.json();
  if (message.stop_reason === "refusal") {
    throw new Error(`${model.id} declined the request (${message.stop_details?.category ?? "refusal"}).`);
  }
  // A response cut off at max_tokens, or one that is all thinking, has no text
  // block. Treating it as "no findings" would pass copy nobody reviewed.
  const text = message.content.find((block) => block.type === "text")?.text;
  if (message.stop_reason !== "end_turn" || text === undefined) {
    throw new Error(`${model.id} returned no result (stop_reason ${message.stop_reason}).`);
  }
  const result = JSON.parse(text);
  return { items: result.items ?? [], result, usage: message.usage };
}

/** Classify in batches of BATCH and merge the findings and usage. */
export async function classify(items, rubricText, call) {
  const merged = { items: [], usage: { input_tokens: 0, output_tokens: 0 } };
  for (let start = 0; start < items.length; start += BATCH) {
    const result = await classifyBatch(items.slice(start, start + BATCH), rubricText, call);
    merged.items.push(...result.items);
    for (const key of Object.keys(result.usage ?? {})) {
      merged.usage[key] = (merged.usage[key] ?? 0) + (result.usage[key] ?? 0);
    }
  }
  return merged;
}

async function classifyBatch(items, rubricText, call) {
  return call({
    model: MODELS.classify,
    effort: "low",
    system: `${rubricText}\n\nYou are doing the Detect job on strings a pull request added to the UI. Report only strings that match a pattern from the table, using the pattern's exact name. A string that matches nothing is not reported.`,
    user: JSON.stringify(items.map(({ id, path, text }) => ({ id, path, text }))),
    format: schema({ id: { type: "integer" }, pattern: { type: "string" }, note: { type: "string" } }),
  });
}

export async function rewrite(flagged, rubricText, call) {
  return call({
    model: MODELS.rewrite,
    effort: "medium",
    system: `${rubricText}\n\nYou are doing the Rewrite job. For each string, return the replacement copy only, with no quotes around it, keeping every \${placeholder} exactly as written.`,
    user: JSON.stringify(flagged.map(({ id, path, text, pattern, note }) => ({ id, path, text, pattern, note }))),
    format: schema({ id: { type: "integer" }, text: { type: "string" } }),
  });
}

/**
 * The source line with the old copy swapped for the new, escaped for the
 * literal it sits in. Null when the copy spans lines, the enclosing syntax is
 * not a plain literal or JSX text, or the rewrite would break it; the caller
 * then shows the rewrite as text instead of a code suggestion.
 */
export function suggestion(source, oldText, newText) {
  const at = source.indexOf(oldText);
  if (at === -1 || /\n/.test(newText)) return null;
  const open = source[at - 1];
  if (open === '"' || open === "'") {
    const escaped = newText.replace(/\\/g, "\\\\").replace(new RegExp(open, "g"), `\\${open}`);
    return source.slice(0, at) + escaped + source.slice(at + oldText.length);
  }
  if (open === "`") {
    // ${placeholders} carry no backslash, so every backslash and backtick is escaped.
    const escaped = newText.replace(/\\/g, "\\\\").replace(/`/g, "\\`");
    return source.slice(0, at) + escaped + source.slice(at + oldText.length);
  }
  // JSX text: right after a tag, or alone on an indented line of its own.
  const before = source.slice(0, at);
  const after = source.slice(at + oldText.length);
  if (open === ">" || (/^\s*$/.test(before) && /^\s*(?:[<{].*)?$/.test(after))) {
    return /[<>{}]/.test(newText) ? null : before + newText + after;
  }
  return null;
}

export function marker({ path, text }) {
  return `<!-- ui-copy ${createHash("sha1").update(`${path}\n${text}`).digest("hex").slice(0, 12)} -->`;
}

/** The `${...}` expressions in a string, sorted, so two strings can be compared. */
export function placeholders(text) {
  return (text.match(/\$\{[^}]*\}/g) ?? []).sort();
}

/**
 * Findings by id, or an error when the model answered with an id that was not
 * in the batch or answered one twice. Dropping such an answer could turn a
 * flagged string into a pass, so it fails the check instead.
 */
export function matchFindings(items, answers) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const seen = new Set();
  const findings = [];
  for (const answer of answers) {
    if (!byId.has(answer.id) || seen.has(answer.id)) {
      throw new Error(`${MODELS.classify.id} answered with id ${answer.id}, which is ${seen.has(answer.id) ? "a duplicate" : "not in the batch"}.`);
    }
    seen.add(answer.id);
    findings.push({ ...byId.get(answer.id), pattern: answer.pattern, note: answer.note });
  }
  return findings;
}

/**
 * A rewrite is only offered when it keeps the original's placeholders: one
 * added or dropped would change what the code renders, not just the words.
 */
export function acceptRewrite(original, rewritten) {
  if (typeof rewritten !== "string" || !rewritten.trim()) return null;
  const same = JSON.stringify(placeholders(original)) === JSON.stringify(placeholders(rewritten));
  return same ? rewritten : null;
}

export function commentBody(finding) {
  const fix = finding.rewrite ? suggestion(finding.source, finding.text, finding.rewrite) : null;
  const lines = [`**${finding.pattern}**: ${finding.note}`, ""];
  if (fix) lines.push("```suggestion", fix, "```");
  else if (finding.rewrite) lines.push(`Suggested copy: ${finding.rewrite}`);
  else lines.push("No rewrite is offered for this one; adjust the copy by hand.");
  lines.push("", marker(finding));
  return lines.join("\n");
}

async function github(path, init, fetchImpl) {
  const response = await fetchImpl(`https://api.github.com${path}`, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      ...init?.headers,
    },
  });
  if (!response.ok) throw new Error(`GitHub ${path}: HTTP ${response.status} ${await response.text()}`);
  return response.json();
}

/** Post one review with a comment per finding, skipping ones already posted. */
export async function postReview(findings, fetchImpl = fetch) {
  const { GITHUB_REPOSITORY: repo, PR_NUMBER: pr, HEAD_SHA: sha } = process.env;
  const existing = [];
  for (let page = 1; page <= 5; page += 1) {
    const batch = await github(`/repos/${repo}/pulls/${pr}/comments?per_page=100&page=${page}`, {}, fetchImpl);
    existing.push(...batch.map((comment) => comment.body ?? ""));
    if (batch.length < 100) break;
  }
  const fresh = findings.filter((finding) => !existing.some((body) => body.includes(marker(finding))));
  if (!fresh.length) return 0;
  const review = { commit_id: sha, event: "COMMENT", body: "UI copy review: each comment names the pattern and suggests a rewrite." };
  const comments = fresh.map((finding) => ({ path: finding.path, line: finding.line, side: "RIGHT", body: commentBody(finding) }));
  try {
    await github(`/repos/${repo}/pulls/${pr}/reviews`, { method: "POST", body: JSON.stringify({ ...review, comments }) }, fetchImpl);
  } catch (error) {
    // A line outside the diff (the merge commit renumbered it) makes the
    // whole review a 422. Post the same findings in the review body instead.
    if (!/HTTP 422/.test(error.message)) throw error;
    const body = comments.map((comment) => `\`${comment.path}:${comment.line}\`\n${comment.body}`).join("\n\n");
    await github(`/repos/${repo}/pulls/${pr}/reviews`, { method: "POST", body: JSON.stringify({ ...review, body: `${review.body}\n\n${body}` }) }, fetchImpl);
  }
  return fresh.length;
}

function cost(usage, model) {
  if (!usage) return 0;
  const input = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
  return (input * model.input + (usage.output_tokens ?? 0) * model.output) / 1e6;
}

export function report({ items, findings, usd, waived, posted }) {
  const lines = ["## UI copy review", ""];
  if (!items.length) lines.push("No new user-facing copy in this change.");
  else if (!findings.length) lines.push(`${items.length} new strings, none matched a pattern.`);
  else {
    lines.push(`${findings.length} of ${items.length} new strings matched a pattern.`, "", "| Where | Pattern | Copy | Suggested |", "|---|---|---|---|");
    for (const f of findings) lines.push(`| \`${f.path}:${f.line}\` | ${f.pattern} | ${f.text} | ${f.rewrite ?? "(by hand)"} |`);
    lines.push("", waived ? "Waived by the `slop-waiver` label." : `${posted} suggestions posted on the PR. Accept them, or a CODEOWNER can apply \`slop-waiver\` with a reason.`);
  }
  if (items.length) {
    lines.push("", "<details><summary>Every new string reviewed</summary>", "");
    for (const item of items) lines.push(`- \`${item.path}:${item.line}\` ${item.text}`);
    lines.push("", "</details>");
  }
  if (usd) lines.push("", `Review cost: about $${usd.toFixed(3)}.`);
  const text = lines.join("\n");
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  return findings.length > 0 && !waived ? 1 : 0;
}

export async function main(argv, call = callClaude) {
  const baseIndex = argv.indexOf("--base");
  const base = baseIndex !== -1 ? argv[baseIndex + 1] : git(["merge-base", "HEAD", "origin/main"]).trim();
  const dryRun = argv.includes("--dry-run");
  const waived = process.env.SLOP_WAIVER === "true";
  const items = collectAdded(base);
  if (!items.length) return report({ items, findings: [], usd: 0, waived, posted: 0 });
  const text = await copyRubric();
  const classified = await classify(items, text, call);
  let usd = cost(classified.usage, MODELS.classify);
  let findings = matchFindings(items, classified.items);
  if (findings.length) {
    const rewritten = await rewrite(findings, text, call);
    usd += cost(rewritten.usage, MODELS.rewrite);
    const rewrites = new Map(rewritten.items.map((r) => [r.id, r.text]));
    findings = findings.map((f) => ({ ...f, rewrite: acceptRewrite(f.text, rewrites.get(f.id)) }));
  }
  const posted = findings.length && !dryRun && process.env.PR_NUMBER ? await postReview(findings) : 0;
  return report({ items, findings, usd, waived, posted });
}

// Compared as URLs: on Windows argv[1] is a `C:\` path, not a `file:` URL.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`::error::${error.message}`);
      process.exitCode = 1;
    }
  );
}
