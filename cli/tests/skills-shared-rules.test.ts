/**
 * Some rules are repeated word for word across skills, because an agent
 * loads one skill at a time and must not miss them. Each copy must stay
 * identical: when one changes, change every file listed with it.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const skillsRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../skills",
);

const CLOUD = "mcpjam-cloud/SKILL.md";
const INSPECTOR = "mcp-inspector/SKILL.md";
const EVALS = "run-mcpjam-evals/SKILL.md";

const SHARED_RULES: { rule: string; files: string[] }[] = [
  {
    rule: "Never run `mcpjam cloud …` to test a server the user gave you by URL when a local command answers the question. Local commands reach it directly; Cloud commands act on the user's MCPJam projects.",
    files: [CLOUD, INSPECTOR],
  },
  {
    rule: "needs an MCPJam login or `sk_` key for every run, BYOK included",
    files: [CLOUD, INSPECTOR],
  },
  {
    rule: "`mcpjam conformance run` uploads its results whenever `MCPJAM_API_KEY` is set. The single-suite conformance commands upload only with `--upload`.",
    files: [CLOUD, INSPECTOR],
  },
  {
    rule: "Give the user the step its `action` names and its `url`, copied exactly, and nothing else.",
    files: [CLOUD, EVALS],
  },
  {
    rule: "relay the one step the refusal's message names, with its link copied exactly, and nothing else.",
    files: [CLOUD, EVALS],
  },
  {
    rule: "Never pay, upgrade, or buy credits yourself.",
    files: [CLOUD, EVALS],
  },
  {
    rule: "can say to check the server connection when the cause was a model or credit failure, even with the `connection` and `discovery` stages `passed`. Trust the stage states and the iteration's error over that line.",
    files: [CLOUD, EVALS],
  },
];

// Line wrapping is not a divergence.
const normalize = (text: string) => text.replace(/\s+/g, " ");

test("rules repeated across skills stay identical", () => {
  const skills = new Map<string, string>();
  const read = (file: string) => {
    if (!skills.has(file)) {
      skills.set(
        file,
        normalize(readFileSync(path.join(skillsRoot, file), "utf8")),
      );
    }
    return skills.get(file)!;
  };

  for (const { rule, files } of SHARED_RULES) {
    for (const file of files) {
      assert.ok(
        read(file).includes(normalize(rule)),
        `${file} no longer carries this rule word for word; update every copy (${files.join(", ")}):\n${rule}`,
      );
    }
  }
});

test("Cloud spending guidance covers billable imports and experiment starts", () => {
  const skill = readFileSync(path.join(skillsRoot, CLOUD), "utf8");
  const spending =
    skill.split("## Spending and irreversible actions")[1]?.split("\n## ")[0] ??
    "";
  assert.match(
    spending,
    /before any action that spends credits or consumes quota/,
  );
  assert.match(spending, /cloud eval cases import.*a retry can bill again/);
  assert.match(
    spending,
    /cloud eval description-experiment start.*launches two paid arms; proposing does not start them/,
  );
});
