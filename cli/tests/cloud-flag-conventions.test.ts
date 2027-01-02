/**
 * Cloud flag spelling and Commander placeholder conventions.
 *
 * `--org` is the ID-only organization filter. Tunnel registers a server with
 * `--server`; `--id` remains a hidden alias. Placeholders that accept a name
 * or an id are `<id-or-name>`, never camelCase or `name-or-id`.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runCli } from "./support/cli-run.js";

const COMMANDS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../src/commands"
);

const CLOUD_COMMAND_FILES = [
  "auth.ts",
  "cloud.ts",
  "cloud-link.ts",
  "conformance-cloud.ts",
  "clients.ts",
  "climbs.ts",
  "eval.ts",
  "eval-insights.ts",
  "eval-journeys.ts",
  "export-destinations.ts",
  "feedback.ts",
  "goal-lineage-options.ts",
  "goals.ts",
  "held-connectors.ts",
  "images.ts",
  "mocks.ts",
  "organizations.ts",
  "projects.ts",
  "registry.ts",
  "reports.ts",
  "review.ts",
  "readiness-lazy-auth.ts",
  "readiness-publishing-pack.ts",
  "readiness-reviewer.ts",
  "readiness-submission-handoff.ts",
  "readiness-submission-evals.ts",
  "readiness-submissions.ts",
  "readiness-test-plans.ts",
  "studies.ts",
  "secrets.ts",
  "server-accounts.ts",
  "server-connect.ts",
  "server-revisions.ts",
  "sessions.ts",
  "sessions-browser.ts",
  "sessions-export.ts",
  "sessions-tool-errors.ts",
  "skills.ts",
  "swarm-run-judge.ts",
  "swarm-run-launch.ts",
  "swarms.ts",
  "trace-destinations.ts",
  "tunnel.ts",
] as const;

test("Cloud command sources follow flag and placeholder conventions", () => {
  const listed = new Set<string>(CLOUD_COMMAND_FILES);
  for (const file of readdirSync(COMMANDS_DIR)) {
    if (!file.endsWith(".ts")) continue;
    if (file === "readiness.ts") continue;
    if (
      [
        "apps.ts",
        // Local-first, like `inspector.ts`: `mcpjam browser` drives the
        // browser on THIS machine through the local Inspector's own routes and
        // never reaches a cloud project or an API key. Its `--project` is the
        // local project key that names a profile directory, not a cloud
        // project. The hosted bindings (M2) will be cloud commands and belong
        // in the list above when they land.
        "browser.ts",
        "compat.ts",
        "conformance.ts",
        "conformance-run.ts",
        // Local, like `tasks.ts`: `mcpjam events` connects to a server
        // directly (and, for webhook delivery, runs a receiver on THIS
        // machine); it never touches a project or an API key. Its shared
        // context and its `watch` verb live in the two sibling modules.
        "events.ts",
        "events-context.ts",
        "events-watch.ts",
        "inspector.ts",
        "mcp.ts",
        "oauth.ts",
        "prompts.ts",
        "resources.ts",
        // Local-first, like `resources.ts`: `mcpjam skills` connects to a
        // server directly and never touches a project or an API key. The
        // project's own Cloud Skills live in `skills.ts` under `cloud`.
        "server-skills.ts",
        "server.ts",
        "subscriptions.ts",
        "tasks.ts",
        "telemetry.ts",
        // Local, like `server.ts`: `mcpjam test` runs a suite file against
        // servers on THIS machine and never uploads. Its `--api-key`,
        // `--api-url` and `--project` exist only to reach MCPJam-hosted
        // inference, resolved lazily when a case needs it.
        "test.ts",
        "tools.ts",
        "xaa.ts",
      ].includes(file)
    ) {
      continue;
    }
    assert.ok(
      listed.has(file),
      `Cloud command file ${file} is not in CLOUD_COMMAND_FILES`
    );
  }

  for (const file of CLOUD_COMMAND_FILES) {
    const source = readFileSync(path.join(COMMANDS_DIR, file), "utf8");
    assert.doesNotMatch(
      source,
      /--organization-id/,
      `${file} still declares --organization-id; use --org`
    );
    assert.doesNotMatch(
      source,
      /<idOrName>/,
      `${file} uses camelCase <idOrName>; use <id-or-name>`
    );
    assert.doesNotMatch(
      source,
      /<name-or-id/,
      `${file} uses <name-or-id>; use <id-or-name>`
    );
  }
});

test("projects list and create help show --org, not --organization-id", async () => {
  const list = await runCli(["cloud", "projects", "list", "--help"]);
  assert.equal(list.exitCode, 0, list.stderr);
  assert.match(list.stdout, /--org <id>/);
  assert.doesNotMatch(list.stdout, /--organization-id/);

  const create = await runCli(["cloud", "projects", "create", "--help"]);
  assert.equal(create.exitCode, 0, create.stderr);
  assert.match(create.stdout, /--org <id>/);
  assert.doesNotMatch(create.stdout, /--organization-id/);
});

test("projects list --organization-id is an unknown option", async () => {
  const run = await runCli([
    "--format",
    "json",
    "cloud",
    "projects",
    "list",
    "--organization-id",
    "org-1",
  ]);
  assert.equal(run.exitCode, 2);
  assert.match(run.stderr, /unknown option '--organization-id'/i);
});

test("tunnel help shows --server and hides --id", async () => {
  const run = await runCli(["cloud", "tunnel", "--help"]);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(run.stdout, /--server <name>/);
  assert.doesNotMatch(run.stdout, /--id <name>/);
  assert.doesNotMatch(run.stdout, /--id,/);
});
