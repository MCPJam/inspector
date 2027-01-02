import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MARKER,
  commentBody,
  evaluate,
  evidenceSection,
  exemption,
  isUserVisible,
  mediaRefs,
} from "./pr-evidence.mjs";

const UI = ["mcpjam-inspector/client/src/components/logger-view.tsx"];
const SERVER = ["mcpjam-inspector/server/routes/mcp/events.ts"];

// The real template's section, so a placeholder edit there is caught here.
const TEMPLATE_SECTION = readFileSync(
  new URL("../pull_request_template.md", import.meta.url),
  "utf8",
).match(/## Screenshots and recordings[\s\S]*?(?=\n## )/)[0];

const body = (evidence) =>
  `## What this does\n\nText.\n\n## Screenshots and recordings\n\n${evidence}\n\n## Deleted\n\nNothing`;

const rules = (input) => evaluate(input).map((f) => f.rule);

test("user-visible source is UI package code, not tests, stories or the server", () => {
  assert.ok(isUserVisible("mcpjam-inspector/client/src/components/logger-view.tsx"));
  assert.ok(isUserVisible("design-system/src/button.tsx"));
  assert.ok(isUserVisible("chat-ui/src/message.tsx"));
  for (const path of [
    "mcpjam-inspector/client/src/components/__tests__/logger-view.test.tsx",
    "mcpjam-inspector/client/src/components/logger-view.stories.tsx",
    "mcpjam-inspector/server/routes/mcp/events.ts",
    "docs/inspector/events.mdx",
  ]) {
    assert.ok(!isUserVisible(path), path);
  }
});

test("missing: a UI change with the untouched template section is flagged", () => {
  const pr = `## What this does\n\nText.\n\n${TEMPLATE_SECTION}\n## Deleted\n\nNothing`;
  assert.equal(evidenceSection(pr), "| Before | After |\n| --- | --- |\n|  |  |");
  assert.deepEqual(rules({ body: pr, files: UI }), ["missing"]);
});

test("missing: a UI change that says None, or has no section, is flagged", () => {
  assert.deepEqual(rules({ body: body("None: no UI change"), files: UI }), ["missing"]);
  assert.deepEqual(rules({ body: "## What this does\n\nText.", files: UI }), ["missing"]);
});

test("missing: a comment nested to survive one strip pass is still removed", () => {
  const pr = body("<!<!---->-- ![a](/home/u/a.png) -->");
  assert.equal(evidenceSection(pr), "");
  assert.deepEqual(mediaRefs(pr), []);
  assert.deepEqual(rules({ body: pr, files: UI }), ["missing"]);
});

test("missing near miss: a server-only change may say None", () => {
  assert.deepEqual(rules({ body: body("None: no UI change"), files: SERVER }), []);
});

test("missing near miss: a text-only before and after table is evidence", () => {
  const table = "| Before | After |\n| --- | --- |\n| Tool Count: 8 | Tool count |";
  assert.deepEqual(rules({ body: body(table), files: UI }), []);
});

test("unreachable: Devin proxy, file: and local paths are flagged", () => {
  for (const ref of [
    "![after](https://app.devin.ai/api/presigned_proxy?token=abc.def.ghi)",
    '<img src="file:///Users/me/shot.png">',
    "/home/ubuntu/screenshots/after.png",
    "C:\\Users\\me\\Pictures\\after.png",
    "C:/Users/me/Pictures/after.png",
  ]) {
    const findings = evaluate({ body: body(ref), files: SERVER });
    assert.deepEqual(findings.map((f) => f.rule), ["unreachable"], ref);
    assert.ok(!findings[0].message.includes("token="), "drops the presigned token");
  }
});

test("unreachable near miss: GitHub-hosted media and a /Users path in prose pass", () => {
  const pr = body(
    "![after](https://github.com/user-attachments/assets/1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d)\n" +
      "Fixes path handling for /Users/me/project on macOS.\n" +
      "![Card gap 0/2/4px](https://github.com/user-attachments/assets/gap)",
  );
  assert.deepEqual(rules({ body: pr, files: UI }), []);
});

test("a slash inside alt text is not read as a path", () => {
  const url = "https://github.com/user-attachments/assets/gap.png";
  assert.deepEqual(mediaRefs(`![Card gap 0/2/4px](${url})`), [url]);
});

test("mechanical and Dependabot PRs are exempt; other labels are not", () => {
  assert.equal(exemption({ labels: ["mechanical"], author: "olartgabo" }), "labelled mechanical");
  assert.equal(exemption({ labels: [], author: "dependabot[bot]" }), "Dependabot");
  assert.equal(exemption({ labels: ["large-pr"], author: "olartgabo" }), null);
});

test("the comment starts with the marker the workflow finds it by", () => {
  assert.ok(commentBody([]).startsWith(`${MARKER}\n`));
  const text = commentBody([{ rule: "missing", message: "No evidence." }]);
  assert.ok(text.startsWith(MARKER));
  assert.match(text, /advisory/);
  assert.match(text, /- No evidence\./);
});

test("the workflow runs the default branch's rules and cannot approve a PR", () => {
  const workflow = readFileSync(
    new URL("../workflows/pr-evidence.yml", import.meta.url),
    "utf8",
  );
  const refs = [...workflow.matchAll(/^\s+ref: (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(refs, ["${{ github.event.repository.default_branch }}"]);
  assert.equal(workflow.match(/uses: actions\/checkout@/g).length, 1);
  assert.doesNotMatch(workflow, /pull-requests: write/);
});
