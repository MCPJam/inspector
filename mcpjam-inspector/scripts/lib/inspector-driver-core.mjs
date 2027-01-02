/**
 * The pure half of the inspector driver (`scripts/inspector-driver.mjs`):
 * resolving a target, reading steps and the allowlist, classifying what a
 * page emitted, and formatting the report. No browser, no processes, so
 * `node --test` covers it without Playwright.
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/** Kinds that fail a run. `console-warning` is reported but never fails. */
const FAILING_KINDS = new Set([
  "console-error",
  "page-error",
  "request-failed",
  "navigation-failed",
  "no-app-shell",
  "not-found",
  "still-loading",
  "step-failed",
  "wrong-route",
  "capture-failed",
]);

export function isFailingKind(kind) {
  return FAILING_KINDS.has(kind) || /^http-[45]\d\d$/.test(kind);
}

// ── targets ───────────────────────────────────────────────────────────────

/**
 * A surface id, nav segment or sidebar title, a path, or an absolute URL, to
 * the URL to load. Project surfaces resolve to their logical path; the app
 * canonicalizes it to `/p/<projectId>/...` itself.
 */
export function resolveTarget(target, surfaces, baseUrl) {
  if (/^https?:\/\//i.test(target)) return { url: target, surfaceId: null };
  if (target.startsWith("/")) {
    return { url: new URL(target, baseUrl).href, surfaceId: null };
  }
  const wanted = target.toLowerCase();
  const surface =
    surfaces.find((s) => s.id === wanted) ??
    surfaces.find((s) => s.navSegments.includes(wanted)) ??
    surfaces.find((s) => s.title.toLowerCase() === wanted);
  if (!surface) {
    const near = surfaces
      .map((s) => s.id)
      .filter((id) => id.includes(wanted) || wanted.includes(id));
    throw new Error(
      `Unknown surface "${target}".` +
        (near.length ? ` Did you mean: ${near.join(", ")}?` : "") +
        " Run `surfaces` for the list, or pass a /path or URL.",
    );
  }
  return {
    url: new URL(surface.canonicalPath, baseUrl).href,
    surfaceId: surface.id,
  };
}

/** `localhost:6274` parses as a URL with scheme `localhost:`, so check it. */
export function assertHttpUrl(baseUrl) {
  if (/^https?:\/\//i.test(baseUrl) && URL.canParse(baseUrl)) return;
  throw new Error(
    "--base-url (or MCPJAM_DRIVER_BASE_URL) must be a full URL, such as http://localhost:5173.",
  );
}

/** Accepts a bare token or a whole access link (`...#token=...`). */
export function parseAccessToken(value) {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^[A-Za-z0-9_-]{24,}$/.test(trimmed)) return trimmed;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  const token = new URLSearchParams(new URL(trimmed).hash.slice(1)).get(
    "token",
  );
  return token && /^[A-Za-z0-9_-]{24,}$/.test(token) ? token : null;
}

/**
 * The token `start` recorded, only when the driver is pointed at that same
 * instance: the browser seeds it into the target's localStorage, so another
 * origin must never receive it.
 */
export function recordedToken(baseUrl, state) {
  if (!state?.token) return null;
  return new URL(baseUrl).origin === new URL(state.baseUrl).origin
    ? state.token
    : null;
}

// ── steps ─────────────────────────────────────────────────────────────────

const STEP_ACTIONS = {
  goto: [],
  click: [],
  hover: [],
  fill: ["value"],
  press: [],
  waitFor: [],
  screenshot: [],
};

/**
 * Steps arrive as `[{ "click": "<selector>" }, ...]` or
 * `{ "start": "<surface>", "steps": [...] }`. Each step names exactly one
 * action; the normalized form is `{ action, target, value?, on?, state? }`.
 */
export function normalizeSteps(input) {
  const list = Array.isArray(input) ? input : input?.steps;
  const start = Array.isArray(input) ? undefined : input?.start;
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(
      'Steps must be a non-empty array, or an object with a "steps" array.',
    );
  }
  const steps = list.map((step, index) => {
    const where = `step ${index + 1}`;
    if (!step || typeof step !== "object" || Array.isArray(step)) {
      throw new Error(`${where}: expected an object like {"click": "..."}`);
    }
    const actions = Object.keys(step).filter((key) => key in STEP_ACTIONS);
    if (actions.length !== 1) {
      throw new Error(
        `${where}: name exactly one action (${Object.keys(STEP_ACTIONS).join(", ")}).`,
      );
    }
    const action = actions[0];
    const target = step[action];
    if (typeof target !== "string" || target === "") {
      throw new Error(`${where}: "${action}" needs a non-empty string.`);
    }
    for (const field of STEP_ACTIONS[action]) {
      if (typeof step[field] !== "string") {
        throw new Error(`${where}: "${action}" needs a string "${field}".`);
      }
    }
    if (
      step.state !== undefined &&
      !["visible", "hidden"].includes(step.state)
    ) {
      throw new Error(`${where}: "state" must be "visible" or "hidden".`);
    }
    return {
      action,
      target,
      ...(step.value !== undefined ? { value: step.value } : {}),
      ...(step.on !== undefined ? { on: String(step.on) } : {}),
      ...(step.state !== undefined ? { state: step.state } : {}),
    };
  });
  return { start, steps };
}

/** A run always begins on a page: a leading `goto`, or one made from `start`. */
export function withStartStep(steps, start) {
  if (steps[0].action === "goto") return steps;
  if (!start) {
    throw new Error(
      'The first step must be {"goto": ...}, or give a "start" surface (or --start).',
    );
  }
  return [{ action: "goto", target: start }, ...steps];
}

/**
 * Selector shorthands on top of Playwright's own engines (`role=`, `text=`,
 * `css=`, `data-testid=`): `testid=`, `label=` and `placeholder=` map to the
 * matching `getBy*` call, which is how the app's components are labelled.
 */
export function parseSelector(selector) {
  const match = /^(testid|label|placeholder)=(.+)$/s.exec(selector);
  if (match) return { by: match[1], value: match[2] };
  return { by: "selector", value: selector };
}

/** Fill values can be credentials, so the text names the field and hides the value. */
export function describeStep(step) {
  const parts = [step.action, step.target];
  if (step.value !== undefined) parts.push("(value hidden)");
  if (step.on !== undefined) parts.push(`on ${step.on}`);
  if (step.state !== undefined) parts.push(step.state);
  return parts.join(" ");
}

// ── allowlist ─────────────────────────────────────────────────────────────

/**
 * Validated allowlist rules. Each rule needs a reason, so the file explains
 * why every piece of tolerated noise is tolerated.
 */
export function parseAllowlist(json, source = "allowlist") {
  const rules = Array.isArray(json) ? json : json?.rules;
  if (!Array.isArray(rules)) {
    throw new Error(`${source}: expected { "rules": [...] }.`);
  }
  return rules.map((rule, index) => {
    const where = `${source} rule ${index + 1}`;
    if (typeof rule?.match !== "string" || rule.match === "") {
      throw new Error(`${where}: "match" must be a non-empty regex string.`);
    }
    if (typeof rule.reason !== "string" || rule.reason.trim() === "") {
      throw new Error(`${where}: "reason" is required.`);
    }
    if (rule.kind !== undefined && typeof rule.kind !== "string") {
      throw new Error(`${where}: "kind" must be a string.`);
    }
    return {
      kind: rule.kind ?? "*",
      pattern: new RegExp(rule.match),
      reason: rule.reason,
    };
  });
}

/** `http-4xx` covers every 4xx status; `*` covers every kind. */
export function kindMatches(ruleKind, kind) {
  if (ruleKind === "*") return true;
  const family = /^http-(\d)xx$/.exec(ruleKind);
  if (family) return new RegExp(`^http-${family[1]}\\d\\d$`).test(kind);
  return ruleKind === kind;
}

export function findAllowRule(rules, issue) {
  return rules.find(
    (rule) =>
      kindMatches(rule.kind, issue.kind) && rule.pattern.test(issue.text),
  );
}

// ── issues ────────────────────────────────────────────────────────────────

const SECRET_PARAM = /token|secret|key|code|session|password|signature/i;

/** URL userinfo and credential-like query values never reach a report. */
export function redactUrl(raw) {
  if (raw.startsWith("data:")) return `${raw.slice(0, 40)}...`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  url.username = "";
  url.password = "";
  for (const key of [...url.searchParams.keys()]) {
    if (SECRET_PARAM.test(key)) url.searchParams.set(key, "REDACTED");
  }
  // OAuth can return its code or token in the fragment instead of the query.
  for (const [key, value] of new URLSearchParams(url.hash.slice(1))) {
    if (value && SECRET_PARAM.test(key)) {
      url.hash = "REDACTED";
      break;
    }
  }
  return url.href;
}

const URL_IN_TEXT = /(?:https?|wss?):\/\/[^\s"'<>`]*[^\s"'<>`.,;:)]/gi;

/** A value as typed, and as a URL or a redacted URL would carry it. */
function spellings(secret) {
  const form = new URLSearchParams({ v: secret }).toString().slice(2);
  return [
    secret,
    redactText(secret),
    redactUrl(secret),
    encodeURIComponent(secret),
    form,
  ];
}

/**
 * Free text (console lines, stacks, Playwright errors) with every URL in it
 * redacted and each of `secrets` replaced, so it can go into a report.
 */
export function redactText(text, secrets = []) {
  const out = String(text).replace(URL_IN_TEXT, (url) => redactUrl(url));
  // Longest first, so a value that contains another is replaced whole.
  const values = secrets
    .filter(Boolean)
    .flatMap(spellings)
    .sort((a, b) => b.length - a.length)
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (values.length === 0) return out;
  return out.replace(new RegExp(values.join("|"), "g"), "[redacted]");
}

/**
 * Remove `secrets` from recorded events in place: the app can echo what a
 * step typed in a request URL or a console line.
 */
export function redactEvents(events, secrets) {
  for (const event of events) event.text = redactText(event.text, secrets);
}

/** A `goto` target (surface, /path or URL) with its credentials removed. */
export function redactTarget(target) {
  if (!target.startsWith("/")) return redactText(target);
  const placeholder = "http://placeholder";
  return redactUrl(new URL(target, placeholder).href).slice(placeholder.length);
}

/** A step as it may be written to a report: no fill value, no URL credentials. */
export function redactStep(step) {
  return {
    ...step,
    ...(step.action === "goto" ? { target: redactTarget(step.target) } : {}),
    ...(step.value !== undefined ? { value: "[redacted]" } : {}),
  };
}

// ── routes ────────────────────────────────────────────────────────────────

/** A path without the `/p/<projectId>` prefix the app adds to project routes. */
function logicalPath(pathname) {
  return pathname.replace(/^\/p\/[^/]+/, "") || "/";
}

function matchesPattern(path, pattern) {
  const have = path.split("/").filter(Boolean);
  const want = pattern.split("/").filter(Boolean);
  return (
    have.length === want.length &&
    want.every((part, i) => part.startsWith(":") || part === have[i])
  );
}

/**
 * Why the page that loaded is not the one asked for, or null when it is. A
 * surface must land on one of its own route patterns; a path or URL must land
 * on the same origin and path. A clean shell elsewhere would otherwise pass
 * under the requested name.
 */
export function routeMismatch({ requestedUrl, finalUrl, surface }) {
  const requested = new URL(requestedUrl);
  const final = new URL(finalUrl);
  const landed = logicalPath(final.pathname);
  const ok =
    final.origin === requested.origin &&
    (surface
      ? surface.routePatterns.some((pattern) => matchesPattern(landed, pattern))
      : requested.pathname.startsWith("/p/")
        ? final.pathname === requested.pathname
        : landed === logicalPath(requested.pathname));
  if (ok) return null;
  const wanted = surface
    ? `surface ${surface.id} (${surface.canonicalPath})`
    : redactUrl(requested.href);
  // A same-origin landing is named by path alone, so no allowlist rule written
  // as `landed on /...` can match a landing on another instance.
  const redacted = new URL(redactUrl(final.href));
  const landedOn =
    final.origin === requested.origin
      ? `${redacted.pathname}${redacted.search}${redacted.hash}`
      : redacted.href;
  // The project id varies per account, so an allowlist rule can match the rest.
  return `asked for ${wanted}, landed on ${landedOn.replace(
    /^([a-z]+:\/\/[^/]+)?\/p\/[^/?#]+/,
    "$1/p/<id>",
  )}`;
}

/** One line, bounded, so a report stays greppable. */
export function oneLine(text, max = 220) {
  // Playwright colors its call logs; escape codes are noise in a text report.
  const flat = String(text)
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

/**
 * Split raw events into failing issues, warnings and allowed noise,
 * collapsing repeats into one entry with a count.
 */
export function classifyIssues(events, rules) {
  const buckets = {
    issues: new Map(),
    warnings: new Map(),
    allowed: new Map(),
  };
  for (const event of events) {
    const text = oneLine(redactText(event.text));
    const rule = findAllowRule(rules, { kind: event.kind, text });
    const bucket = rule
      ? buckets.allowed
      : isFailingKind(event.kind)
        ? buckets.issues
        : buckets.warnings;
    const key = `${event.kind}\u0000${text}`;
    const existing = bucket.get(key);
    if (existing) existing.count += 1;
    else
      bucket.set(key, {
        kind: event.kind,
        text,
        count: 1,
        ...(rule ? { reason: rule.reason } : {}),
      });
  }
  return {
    issues: [...buckets.issues.values()],
    warnings: [...buckets.warnings.values()],
    allowed: [...buckets.allowed.values()],
  };
}

function countOf(entries) {
  return entries.reduce((sum, entry) => sum + entry.count, 0);
}

function kindSummary(entries) {
  const byKind = new Map();
  for (const entry of entries) {
    byKind.set(entry.kind, (byKind.get(entry.kind) ?? 0) + entry.count);
  }
  return [...byKind].map(([kind, n]) => `${kind} x${n}`).join(", ");
}

function entryLine(label, entry) {
  const times = entry.count > 1 ? ` (x${entry.count})` : "";
  return `  ${label.padEnd(7)} ${entry.kind.padEnd(15)} ${entry.text}${times}`;
}

/** Keeps a noisy page from burying the issues under warnings. */
const MAX_WARNING_LINES = 8;

/**
 * The compact text report for one `open` or `run`. Every finding line starts
 * with ISSUE or WARN and the last line with RESULT, so `grep` finds them.
 */
export function formatPageReport(report) {
  const { classified } = report;
  const lines = [
    `${report.label} -> ${report.finalUrl ? redactUrl(report.finalUrl) : "(no page)"}  (${report.seconds.toFixed(1)}s)`,
    `  title   ${report.title || "(none)"}`,
  ];
  for (const step of report.steps ?? []) {
    const status = step.ok ? "ok  " : "FAIL";
    const tail = step.ok ? "" : `  ${oneLine(step.error, 300)}`;
    lines.push(
      `  step ${String(step.index).padStart(2)} ${status} ${describeStep(step)}${tail}`,
    );
  }
  for (const entry of classified.issues) lines.push(entryLine("ISSUE", entry));
  for (const entry of classified.warnings.slice(0, MAX_WARNING_LINES)) {
    lines.push(entryLine("WARN", entry));
  }
  if (classified.warnings.length > MAX_WARNING_LINES) {
    lines.push(
      `  WARN    ... ${classified.warnings.length - MAX_WARNING_LINES} more in the report file`,
    );
  }
  if (classified.allowed.length > 0) {
    lines.push(
      `  allowed ${countOf(classified.allowed)} (${kindSummary(classified.allowed)})`,
    );
  }
  for (const [label, path] of Object.entries(report.artifacts)) {
    lines.push(`  ${label.padEnd(7)} ${path}`);
  }
  lines.push(resultLine(classified));
  return lines.join("\n");
}

export function resultLine(classified) {
  const failed = classified.issues.length > 0;
  return (
    `RESULT ${failed ? "fail" : "ok"} issues=${countOf(classified.issues)}` +
    ` warnings=${countOf(classified.warnings)} allowed=${countOf(classified.allowed)}`
  );
}

/** One sweep row: status, surface, where it landed, counts, first issue. */
export function formatSweepLine(row, idWidth = 20) {
  const { classified } = row;
  const failed = classified.issues.length > 0;
  const first = classified.issues[0];
  return [
    failed ? "FAIL" : "ok  ",
    row.surfaceId.padEnd(idWidth),
    (row.finalPath ?? "(no page)").padEnd(32),
    `issues=${countOf(classified.issues)}`,
    `warnings=${countOf(classified.warnings)}`,
    `${row.seconds.toFixed(1)}s`,
    ...(first ? [`first=${first.kind}: ${oneLine(first.text, 120)}`] : []),
  ].join("  ");
}

/** The final URL's path with the project id shortened, for sweep rows. */
export function displayPath(finalUrl) {
  if (!finalUrl) return null;
  const { pathname } = new URL(finalUrl);
  return pathname.replace(/^\/p\/[^/]+/, "/p/<id>");
}

export function artifactSlug(label) {
  return (
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "page"
  );
}

// ── evidence ──────────────────────────────────────────────────────────────

/** `record` captures both themes unless `--theme` picks one. */
export const EVIDENCE_THEMES = ["light", "dark"];

function commitLine(commit) {
  if (!commit) {
    return "Commit: not captured. The instance came from --base-url, so the driver cannot tell which code it served.";
  }
  return commit.dirty
    ? `Commit: \`${commit.sha}\` plus uncommitted changes. Not a reviewable state: commit, then record again.`
    : `Commit: \`${commit.sha}\``;
}

function placeholder(name) {
  return name ? `[attach ${name}]` : "not captured";
}

function findingLines(prefix, run) {
  if (!run) return [`- ${prefix}: not captured`];
  const lines = [`- ${prefix}: ${run.result}`];
  for (const entry of run.issues)
    lines.push(`  - ${entryLine("ISSUE", entry).trim()}`);
  for (const entry of run.warnings.slice(0, MAX_WARNING_LINES)) {
    lines.push(`  - ${entryLine("WARN", entry).trim()}`);
  }
  if (run.warnings.length > MAX_WARNING_LINES) {
    lines.push(
      `  - ${run.warnings.length - MAX_WARNING_LINES} more warnings in the JSON report`,
    );
  }
  return lines;
}

function artifactLines(folder, evidence) {
  const lines = [];
  const at = (name) => `\`${folder ? `${folder}/` : ""}${name}\``;
  for (const run of evidence.runs) {
    const { theme, artifacts } = run;
    lines.push(
      `- ${at(artifacts.screenshot)}: the page after the last step, ${theme} theme.`,
      artifacts.video
        ? `- ${at(artifacts.video)}: recording of the whole run, ${theme} theme.`
        : `- ${theme} recording: not captured.`,
      `- ${at(artifacts.aria)}: ARIA snapshot of the final page, ${theme} theme.`,
      `- ${at(artifacts.report)}: full JSON report, ${theme} theme.`,
    );
    for (const shot of artifacts.steps) {
      lines.push(`- ${at(shot)}: screenshot a step asked for, ${theme} theme.`);
    }
  }
  return lines;
}

function runFor(evidence, theme) {
  return evidence.runs.find((run) => run.theme === theme) ?? null;
}

function stepList(evidence) {
  return evidence.steps.map((step, i) => `${i + 1}. ${step}`);
}

/**
 * The `evidence.md` for one `record`: ready to paste under the PR template's
 * "Screenshots and recordings", with file names where the images go. A theme
 * or artifact the run did not produce says "not captured" instead of
 * disappearing, so a reviewer sees the gap.
 */
export function formatEvidence(evidence) {
  const row = (theme) => {
    const run = runFor(evidence, theme);
    return `| ${theme} | ${placeholder(run?.artifacts.screenshot)} | ${placeholder(run?.artifacts.video)} |`;
  };
  return [
    "## Screenshots and recordings",
    "",
    commitLine(evidence.commit),
    "",
    `Captured ${evidence.capturedAt} by the inspector driver, ${evidence.settings.browser} Chromium at ${evidence.viewport}.`,
    "",
    "| Theme | Final screenshot | Recording |",
    "| --- | --- | --- |",
    ...EVIDENCE_THEMES.map(row),
    "",
    "### Steps",
    "",
    ...stepList(evidence),
    "",
    "### Console and network",
    "",
    ...EVIDENCE_THEMES.flatMap((theme) =>
      findingLines(theme, runFor(evidence, theme)),
    ),
    "",
    "### Artifacts",
    "",
    ...artifactLines(null, evidence),
    "",
  ].join("\n");
}

/**
 * A before/after pair only means something when both ran the same steps
 * under the same settings. Steps compare by their recorded fields, not the
 * display text, which two different steps can share. Returns the themes both
 * sides captured.
 */
export function assertComparable(before, after) {
  const problems = [];
  if (before.viewport !== after.viewport) {
    problems.push(`viewport ${before.viewport} vs ${after.viewport}`);
  }
  for (const key of ["browser", "fresh"]) {
    if (before.settings?.[key] !== after.settings?.[key]) {
      problems.push(
        `${key} ${before.settings?.[key]} vs ${after.settings?.[key]}`,
      );
    }
  }
  if (
    !before.canonicalSteps ||
    JSON.stringify(before.canonicalSteps) !==
      JSON.stringify(after.canonicalSteps)
  ) {
    problems.push("the steps differ");
  }
  const themes = EVIDENCE_THEMES.filter(
    (theme) => runFor(before, theme) && runFor(after, theme),
  );
  if (themes.length === 0) problems.push("no theme was captured on both");
  if (problems.length > 0) {
    throw new Error(
      `before and after are not the same run (${problems.join("; ")}). Record both with the same steps file and options.`,
    );
  }
  return themes;
}

/** The `evidence.md` that sets a `before` and an `after` record side by side. */
export function formatComparison(before, after) {
  const themes = assertComparable(before, after);
  const cell = (evidence, folder, theme, key) => {
    const name = runFor(evidence, theme)?.artifacts[key];
    return placeholder(name && `${folder}/${name}`);
  };
  const table = (key) =>
    themes.map(
      (theme) =>
        `| ${theme} | ${cell(before, "before", theme, key)} | ${cell(after, "after", theme, key)} |`,
    );
  return [
    "## Screenshots and recordings",
    "",
    `Before. ${commitLine(before.commit)} Captured ${before.capturedAt}.`,
    "",
    `After. ${commitLine(after.commit)} Captured ${after.capturedAt}.`,
    "",
    `Same steps on both, ${after.settings.browser} Chromium at ${after.viewport}.`,
    "",
    "| Theme | Before | After |",
    "| --- | --- | --- |",
    ...table("screenshot"),
    "",
    "| Recording | Before | After |",
    "| --- | --- | --- |",
    ...table("video"),
    "",
    "### Steps",
    "",
    ...stepList(after),
    "",
    "### Console and network",
    "",
    ...themes.flatMap((theme) => [
      ...findingLines(`before, ${theme}`, runFor(before, theme)),
      ...findingLines(`after, ${theme}`, runFor(after, theme)),
    ]),
    "",
    "### Artifacts",
    "",
    ...artifactLines("before", before),
    ...artifactLines("after", after),
    "",
  ].join("\n");
}

// ── processes ─────────────────────────────────────────────────────────────

/**
 * npm's JS entry point, run with this Node so no shell is needed: Node
 * refuses to spawn the Windows `npm.cmd` shim without one (CVE-2024-27980).
 * Null means "use `npm` from PATH", which is fine outside Windows.
 */
export function resolveNpmCli({
  env = process.env,
  execPath = process.execPath,
  exists = existsSync,
} = {}) {
  if (env.npm_execpath && /npm-cli\.[cm]?js$/.test(env.npm_execpath)) {
    return env.npm_execpath;
  }
  const bundled = join(
    dirname(execPath),
    "node_modules",
    "npm",
    "bin",
    "npm-cli.js",
  );
  if (exists(bundled)) return bundled;
  const unixPrefix = join(
    dirname(execPath),
    "..",
    "lib",
    "node_modules",
    "npm",
    "bin",
    "npm-cli.js",
  );
  return exists(unixPrefix) ? unixPrefix : null;
}

/** The launcher log without the line that signs a browser in. */
export function redactLog(text) {
  return text
    .split(/\r?\n/)
    .map((line) => (/[#&]token=/.test(line) ? "[access link redacted]" : line))
    .join("\n");
}
