/**
 * The `mcpjam cloud` namespace: account-bound commands live only under
 * `cloud`, and the frozen local surface stays at the root.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test from "node:test";
import { FROZEN_LOCAL_COMMANDS } from "./local-contract.test.js";
import { runCli } from "./support/cli-run.js";
import { parseHelpCommandNames } from "./support/help.js";

const MOVED_CLOUD_GROUPS = [
  "login",
  "logout",
  "whoami",
  "status",
  "link",
  "organizations",
  "projects",
  "eval",
  "sessions",
  "clients",
  // `journeys` survives as an ALIAS of this row — see the note on `studies`.
  "goals",
  "personas",
  "swarms",
  // The merged group. `scenarios` and `user-testing` survive as ALIASES, which
  // Commander renders on the same help row rather than as rows of their own —
  // so the frozen list names what the row is called, and the alias coverage
  // lives in studies-cli.test.ts.
  "studies",
  "images",
  "tunnel",
] as const;

test("root help names local and cloud modes", async () => {
  const run = await runCli(["--help"]);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(run.stdout, /locally/);
  assert.match(run.stdout, /mcpjam cloud/);

  const root = parseHelpCommandNames(run.stdout);
  for (const name of FROZEN_LOCAL_COMMANDS) {
    assert.ok(
      root.includes(name),
      `frozen local command missing from root: ${name}`
    );
  }
  assert.ok(root.includes("cloud"), "root help must list the cloud command");
  assert.ok(!root.includes("environments"));
  for (const name of MOVED_CLOUD_GROUPS) {
    assert.ok(
      !root.includes(name),
      `account-bound command still at root: ${name}`
    );
  }
});

test("old account-bound root paths are unknown commands", async () => {
  const run = await runCli(["--format", "json", "login"]);
  assert.equal(run.exitCode, 2);
  assert.equal(run.stdout, "");
  const payload = JSON.parse(run.stderr) as {
    error?: { code?: string; message?: string };
  };
  assert.equal(payload.error?.code, "USAGE_ERROR");
  assert.match(payload.error?.message ?? "", /unknown command 'login'/);
});

test("cloud --help lists the moved account-bound groups", async () => {
  const run = await runCli(["cloud", "--help"]);
  assert.equal(run.exitCode, 0, run.stderr);
  const names = parseHelpCommandNames(run.stdout);
  // `images` is the sandbox images beta: help lists it only where the
  // organization has it, and this run has no features cache.
  for (const name of MOVED_CLOUD_GROUPS.filter((name) => name !== "images")) {
    assert.ok(names.includes(name), `cloud help missing ${name}`);
  }
  assert.ok(!names.includes("images"));
  for (const name of FROZEN_LOCAL_COMMANDS) {
    assert.ok(
      !names.includes(name),
      `local command listed under cloud: ${name}`
    );
  }
  assert.ok(!names.includes("environments"));
});

const ENVIRONMENT_PROJECTS = [
  {
    id: "proj-disabled",
    name: "Disabled",
    description: null,
    icon: null,
    organizationId: "org-disabled",
    visibility: null,
    createdAt: 1,
    updatedAt: 2,
  },
  {
    id: "proj-enabled",
    name: "Enabled",
    description: null,
    icon: null,
    organizationId: "org-enabled",
    visibility: null,
    createdAt: 2,
    updatedAt: 1,
  },
];

async function startEnvironmentFixture(): Promise<{
  baseUrl: string;
  requestUrls: string[];
  environmentRequests: string[];
  close: () => Promise<void>;
}> {
  const requestUrls: string[] = [];
  const environmentRequests: string[] = [];
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fixture");
    const request = `${req.method ?? "GET"} ${url.pathname}${url.search}`;
    requestUrls.push(request);
    res.setHeader("content-type", "application/json");

    if (url.pathname === "/api/v1/projects") {
      res.end(JSON.stringify({ items: ENVIRONMENT_PROJECTS }));
      return;
    }
    if (url.pathname === "/api/v1/me/features") {
      res.end(
        JSON.stringify({
          enabled: ["environments"],
          organizations: [
            { organizationId: "org-disabled", enabled: [] },
            { organizationId: "org-enabled", enabled: ["environments"] },
          ],
        })
      );
      return;
    }
    if (url.pathname.includes("/environments")) {
      environmentRequests.push(request);
      res.end(JSON.stringify({ items: [] }));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ code: "NOT_FOUND", message: url.pathname }));
  });

  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("fixture server has no address");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}/api/v1`,
    requestUrls,
    environmentRequests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      ),
  };
}

test("environment commands check the selected organization before dispatch", async () => {
  const fixture = await startEnvironmentFixture();
  try {
    const run = await runCli([
      "--format",
      "json",
      "--quiet",
      "cloud",
      "environments",
      "list",
      "--project",
      "proj-disabled",
      "--api-key",
      "sk_test",
      "--api-url",
      fixture.baseUrl,
    ]);
    assert.equal(run.exitCode, 1, run.stderr);
    assert.equal(run.stdout, "");
    const payload = JSON.parse(run.stderr) as {
      error?: { code?: string; message?: string };
    };
    assert.equal(payload.error?.code, "FORBIDDEN");
    assert.match(
      payload.error?.message ?? "",
      /Environments are not available/
    );
    assert.ok(fixture.requestUrls.some((url) => url.includes("/me/features")));
    assert.deepEqual(fixture.environmentRequests, []);
  } finally {
    await fixture.close();
  }
});

test("environment commands dispatch for the selected enabled organization", async () => {
  const fixture = await startEnvironmentFixture();
  try {
    const run = await runCli([
      "--format",
      "json",
      "--quiet",
      "cloud",
      "environments",
      "list",
      "--project",
      "proj-enabled",
      "--api-key",
      "sk_test",
      "--api-url",
      fixture.baseUrl,
    ]);
    assert.equal(run.exitCode, 0, run.stderr);
    const response = JSON.parse(run.stdout) as {
      items: unknown[];
      project: { id: string };
    };
    assert.deepEqual(response.items, []);
    assert.equal(response.project.id, "proj-enabled");
    assert.equal(fixture.environmentRequests.length, 1);
    assert.match(
      fixture.environmentRequests[0] ?? "",
      /proj-enabled\/environments/
    );
  } finally {
    await fixture.close();
  }
});

test("environment writes reject malformed revisions before making requests", async () => {
  const fixture = await startEnvironmentFixture();
  try {
    for (const revision of ["", "0x10", "1e3", "9007199254740992"]) {
      const run = await runCli([
        "--format",
        "json",
        "--quiet",
        "cloud",
        "environments",
        "archive",
        "--environment",
        "env-1",
        "--expected-revision",
        revision,
        "--project",
        "proj-enabled",
        "--api-key",
        "sk_test",
        "--api-url",
        fixture.baseUrl,
      ]);
      assert.equal(run.exitCode, 2, run.stderr);
      assert.match(
        run.stderr,
        /--expected-revision must be a non-negative integer/,
      );
    }
    assert.deepEqual(fixture.requestUrls, []);
  } finally {
    await fixture.close();
  }
});

test("environment writes validate local input before capability requests", async () => {
  const fixture = await startEnvironmentFixture();
  try {
    for (const action of ["create", "update"] as const) {
      const actionArgs =
        action === "create"
          ? ["--name", "Env", "--host-id", "host-1"]
          : ["--environment", "env-1", "--expected-revision", "1"];
      const run = await runCli([
        "--format",
        "json",
        "--quiet",
        "cloud",
        "environments",
        action,
        ...actionArgs,
        "--project",
        "proj-enabled",
        "--model",
        "model-1",
        "--model-selection",
        "{invalid",
        "--api-key",
        "sk_test",
        "--api-url",
        fixture.baseUrl,
      ]);
      assert.equal(run.exitCode, 2, run.stderr);
      assert.match(run.stderr, /model-selection/);
      assert.deepEqual(fixture.requestUrls, [], action);
    }
  } finally {
    await fixture.close();
  }
});

test("root help groups local testing, Cloud, and CLI commands", async () => {
  const run = await runCli(["--help"]);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(run.stdout, /Local MCP testing:/);
  assert.match(run.stdout, /MCPJam Cloud:/);
  assert.match(run.stdout, /CLI:/);
});

test("cloud help groups account, workspace, eval, and swarms commands", async () => {
  const run = await runCli(["cloud", "--help"]);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(run.stdout, /Account:/);
  assert.match(run.stdout, /Workspace:/);
  assert.match(run.stdout, /Eval and setup:/);
  assert.match(run.stdout, /Swarms and user testing:/);
});

test("cloud images validate help names the Cloud image linter", async () => {
  const run = await runCli(["cloud", "images", "validate", "--help"]);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(run.stdout, /MCPJam Cloud image linter/);
});

test("cloud capabilities moved under projects; chat-sessions is gone", async () => {
  const capabilities = await runCli([
    "--format",
    "json",
    "cloud",
    "capabilities",
  ]);
  assert.equal(capabilities.exitCode, 2);
  assert.match(capabilities.stderr, /unknown command 'capabilities'/);

  const nested = await runCli(["cloud", "projects", "capabilities", "--help"]);
  assert.equal(nested.exitCode, 0, nested.stderr);
  assert.match(nested.stdout, /Usage: mcpjam cloud projects capabilities/);

  const chatSessions = await runCli([
    "--format",
    "json",
    "cloud",
    "chat-sessions",
  ]);
  assert.equal(chatSessions.exitCode, 2);
  assert.match(chatSessions.stderr, /unknown command 'chat-sessions'/);

  const list = await runCli(["cloud", "sessions", "list", "--help"]);
  assert.equal(list.exitCode, 0, list.stderr);
  assert.match(list.stdout, /Usage: mcpjam cloud sessions list/);
});

test("projects server alias is gone; servers remains", async () => {
  const alias = await runCli([
    "--format",
    "json",
    "cloud",
    "projects",
    "server",
  ]);
  assert.equal(alias.exitCode, 2);
  assert.match(alias.stderr, /unknown command 'server'/);

  const canonical = await runCli(["cloud", "projects", "servers", "--help"]);
  assert.equal(canonical.exitCode, 0, canonical.stderr);
  assert.match(canonical.stdout, /Usage: mcpjam cloud projects servers/);
});

test("mcpjam cloud login --help is the Cloud account login", async () => {
  const run = await runCli(["cloud", "login", "--help"]);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(run.stdout, /Usage: mcpjam cloud login/);
  assert.match(run.stdout, /Log in to MCPJam Cloud/);
});
