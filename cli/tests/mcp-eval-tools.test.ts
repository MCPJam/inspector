import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { PlatformApiClient } from "@mcpjam/sdk/platform";
import {
  EVAL_TOOL_NAMES,
  localEvalToolNames,
  operationAnnotations,
  operationDescription,
} from "@mcpjam/sdk/internal/mcp-surface";
import { createMcpJamMcpServer } from "../src/lib/mcp-server.js";
import { featureCachePath } from "../src/lib/feature-cache.js";
import { runCli } from "./support/cli-run.js";
import {
  EVAL_TOOLS_SIGN_IN_MESSAGE,
  localEvalToolOperations,
  type ResolveEvalToolClient,
} from "../src/lib/mcp-eval-tools.js";
import {
  MCPJAM_MCP_TOOLS,
  type McpJamToolCall,
} from "../src/lib/mcp-tool-runner.js";

type FakeResponse = { status: number; body: unknown; requestId?: string };

/** A real client whose requests never leave the process. */
function clientAnswering(respond: (url: URL) => FakeResponse) {
  const requests: URL[] = [];
  const client = new PlatformApiClient({
    baseUrl: "https://mcpjam.example/api/v1",
    getAuth: () => "sk_test_token",
    fetch: async (input) => {
      const url = new URL(String(input));
      requests.push(url);
      const { status, body, requestId } = respond(url);
      return new Response(JSON.stringify(body), {
        status,
        headers: {
          "content-type": "application/json",
          ...(requestId ? { "x-request-id": requestId } : {}),
        },
      });
    },
  });
  return { client, requests };
}

async function connect(options: {
  evals?: boolean;
  resolveEvalClient?: ResolveEvalToolClient;
  onToolCalled?: (call: McpJamToolCall) => void;
}) {
  const handle = createMcpJamMcpServer({ version: "0.0.0-test", ...options });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "eval-agent", version: "1.0.0" });
  await handle.server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    client,
    async close() {
      await client.close();
      await handle.close();
    },
  };
}

test("without --evals, the tools are the debugging tools alone", async () => {
  const session = await connect({});
  try {
    const { tools } = await session.client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      [...MCPJAM_MCP_TOOLS].sort(),
    );
  } finally {
    await session.close();
  }
});

test("with --evals, it lists the hosted eval tools as the hosted server describes them, minus betas", async () => {
  const session = await connect({ evals: true });
  try {
    const { tools } = await session.client.listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      [...MCPJAM_MCP_TOOLS, ...localEvalToolNames()].sort(),
    );
    for (const operation of localEvalToolOperations()) {
      const tool = byName.get(operation.name);
      assert.ok(tool, operation.name);
      assert.equal(tool.title, operation.title);
      assert.equal(tool.description, operationDescription(operation));
      assert.deepEqual(tool.annotations, operationAnnotations(operation));
    }
    // No features report yet, so the gated betas in the group stay off.
    for (const name of EVAL_TOOL_NAMES) {
      if (!localEvalToolNames().includes(name)) {
        assert.equal(byName.has(name), false, name);
      }
    }
    assert.equal(byName.has("connect_eval_check_repo"), false);
    assert.ok(byName.has("list_projects") && byName.has("run_eval_suite"));
    assert.ok(byName.has("get_tool_errors"), "get_tool_errors reads eval runs");
  } finally {
    await session.close();
  }
});

test("a call runs on the resolved client, names the agent, and reports telemetry", async () => {
  const callers: (string | undefined)[] = [];
  const calls: McpJamToolCall[] = [];
  const { client, requests } = clientAnswering(() => ({
    status: 200,
    body: { items: [{ id: "proj_1", name: "Checkout" }] },
  }));
  const session = await connect({
    evals: true,
    resolveEvalClient: (callerName) => {
      callers.push(callerName);
      return { client, appOrigin: "https://mcpjam.example" };
    },
    onToolCalled: (call) => calls.push(call),
  });
  try {
    const result = (await session.client.callTool({
      name: "list_projects",
      arguments: {},
    })) as { isError?: boolean; structuredContent?: Record<string, unknown> };
    assert.notEqual(result.isError, true);
    assert.deepEqual(
      (result.structuredContent?.items as { id: string }[]).map(
        (item) => item.id,
      ),
      ["proj_1"],
    );
    assert.ok(Array.isArray(result.structuredContent?.permalinks));
    assert.equal(requests[0]?.pathname, "/api/v1/projects");
    assert.deepEqual(callers, ["eval-agent"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.tool, "list_projects");
    assert.equal(calls[0]?.success, true);
  } finally {
    await session.close();
  }
});

test("compare_eval_run returns the server's optional environment summary", async () => {
  const environmentSummary = {
    client: "same",
    model: "changed",
    serverVersions: "unknown",
    skillPins: "same",
    accounts: "redacted",
  };
  const { client } = clientAnswering((url) => ({
    status: 200,
    body: url.pathname.endsWith("/compare")
      ? { environmentSummary }
      : { items: [{ id: "proj_1", name: "Checkout" }] },
  }));
  const session = await connect({
    evals: true,
    resolveEvalClient: () => ({ client, appOrigin: "https://mcpjam.example" }),
  });
  try {
    const result = await session.client.callTool({
      name: "compare_eval_run",
      arguments: { project: "proj_1", runId: "run_1" },
    });
    assert.notEqual(result.isError, true);
    const structuredContent = result.structuredContent;
    assert.ok(structuredContent && typeof structuredContent === "object");
    assert.ok("compare" in structuredContent);
    assert.deepEqual(structuredContent.compare, { environmentSummary });
    assert.ok(Array.isArray(result.content));
    const [block] = result.content;
    assert.ok(block?.type === "text");
    assert.deepEqual(JSON.parse(block.text).compare, { environmentSummary });
  } finally {
    await session.close();
  }
});

test("a refusal keeps the server's code, reason and request id", async () => {
  const calls: McpJamToolCall[] = [];
  const { client } = clientAnswering(() => ({
    status: 400,
    requestId: "req_12345678",
    body: {
      code: "VALIDATION_ERROR",
      message: "Host host_1 is not attached to this suite.",
      details: { reason: "HOST_NOT_ATTACHED" },
    },
  }));
  const session = await connect({
    evals: true,
    resolveEvalClient: () => ({ client, appOrigin: "https://mcpjam.example" }),
    onToolCalled: (call) => calls.push(call),
  });
  try {
    const result = (await session.client.callTool({
      name: "list_projects",
      arguments: {},
    })) as {
      isError?: boolean;
      content: { text: string }[];
      structuredContent?: { error?: Record<string, unknown> };
    };
    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, /^VALIDATION_ERROR: Host host_1/);
    assert.match(result.content[0]!.text, /req_12345678/);
    assert.equal(result.structuredContent?.error?.code, "VALIDATION_ERROR");
    assert.equal(result.structuredContent?.error?.requestId, "req_12345678");
    assert.equal(calls[0]?.success, false);
    assert.equal(calls[0]?.errorCode, "VALIDATION_ERROR");
  } finally {
    await session.close();
  }
});

test("a credit refusal gives the step in place of a wait hint, as the hosted tools do", async () => {
  const recovery = {
    version: 1,
    reason: "allowance_exhausted",
    action: "buy_credits",
    actor: "caller",
    url: "https://app.mcpjam.com/billing",
  };
  const { client } = clientAnswering(() => ({
    status: 429,
    body: {
      code: "RATE_LIMITED",
      message: "Out of credits.",
      details: { recovery, retryAfterMs: 60_000 },
    },
  }));
  const session = await connect({
    evals: true,
    resolveEvalClient: () => ({ client, appOrigin: "https://mcpjam.example" }),
  });
  try {
    const result = (await session.client.callTool({
      name: "list_projects",
      arguments: {},
    })) as {
      isError?: boolean;
      content: { text: string }[];
      structuredContent?: { error?: Record<string, unknown> };
    };
    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent?.error?.creditRecovery, recovery);
    assert.doesNotMatch(result.content[0]!.text, /retry after/i);
    assert.match(result.content[0]!.text, /app\.mcpjam\.com\/billing/);
  } finally {
    await session.close();
  }
});

test("with no sign-in, an eval tool says how to sign in and debugging still works", async () => {
  const saved = {
    MCPJAM_API_KEY: process.env.MCPJAM_API_KEY,
    MCPJAM_AUTH_FILE: process.env.MCPJAM_AUTH_FILE,
  };
  delete process.env.MCPJAM_API_KEY;
  process.env.MCPJAM_AUTH_FILE = path.join(
    await mkdtemp(path.join(tmpdir(), "mcpjam-no-login-")),
    "auth.json",
  );
  const session = await connect({ evals: true });
  try {
    const result = (await session.client.callTool({
      name: "list_eval_suites",
      arguments: {},
    })) as { isError?: boolean; content: { text: string }[] };
    assert.equal(result.isError, true);
    assert.equal(result.content[0]!.text, EVAL_TOOLS_SIGN_IN_MESSAGE);
    const servers = (await session.client.callTool({
      name: "list_servers",
      arguments: {},
    })) as { isError?: boolean };
    assert.notEqual(servers.isError, true);
  } finally {
    await session.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("Preview login lists Journey launch tools and local MCP reads the same origin as cloud eval", async () => {
  const body = {
    origin: {
      sourceSessionId: "session-1",
      goalRunId: "goal-run-1",
      personaName: "Original persona",
      goal: "Original goal",
    },
  };
  const originPath = "/api/v1/projects/project-1/eval-runs/run-1/iterations/iteration-1/origin";
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://fixture").pathname;
    requests.push(pathname);
    res.setHeader("content-type", "application/json");
    if (pathname === "/api/v1/projects") {
      res.end(JSON.stringify({ items: [{ id: "project-1", name: "Fixture" }] }));
    } else if (pathname === originPath) {
      res.end(JSON.stringify(body));
    } else {
      res.writeHead(404).end(JSON.stringify({ code: "NOT_FOUND", message: pathname }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const apiUrl = `http://127.0.0.1:${address.port}/api/v1`;
  const dir = await mkdtemp(path.join(tmpdir(), "mcpjam-origin-"));
  const priorAuthFile = process.env.MCPJAM_AUTH_FILE;
  process.env.MCPJAM_AUTH_FILE = path.join(dir, "auth.json");
  try {
    await writeFile(process.env.MCPJAM_AUTH_FILE, JSON.stringify({
      version: 1,
      issuer: "https://login.example.test",
      clientId: "client_fixture",
      tokenEndpoint: "https://login.example.test/oauth2/token",
      apiUrl,
      accessToken: "fixture-token",
      refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000,
    }));
    await writeFile(featureCachePath(), JSON.stringify({
      apiUrl,
      savedAt: Date.now(),
      enabled: ["evals-preview"],
    }));

    const client = new PlatformApiClient({ baseUrl: apiUrl, getAuth: () => "sk_fixture" });
    const session = await connect({
      evals: true,
      resolveEvalClient: () => ({ client, appOrigin: new URL(apiUrl).origin }),
    });
    try {
      const { tools } = await session.client.listTools();
      const names = tools.map((tool) => tool.name);
      assert.ok(names.includes("estimate_eval_journey"));
      assert.ok(names.includes("run_eval_journey"));
      const result = await session.client.callTool({
        name: "get_eval_iteration_origin",
        arguments: { project: "project-1", runId: "run-1", iterationId: "iteration-1" },
      });
      assert.notEqual(result.isError, true, JSON.stringify(result));
      assert.deepEqual(result.structuredContent, { ...body, permalinks: [] });
    } finally {
      await session.close();
    }

    const cli = await runCli([
      "cloud", "eval", "origin", "--project", "project-1", "--run", "run-1",
      "--iteration", "iteration-1", "--api-url", apiUrl, "--api-key", "sk_fixture",
      "--format", "json",
    ]);
    assert.equal(cli.exitCode, 0, cli.stderr);
    assert.deepEqual(JSON.parse(cli.stdout), body);
    assert.deepEqual(requests.filter((pathname) => pathname !== "/api/v1/projects"), [
      originPath, originPath,
    ]);
  } finally {
    if (priorAuthFile === undefined) delete process.env.MCPJAM_AUTH_FILE;
    else process.env.MCPJAM_AUTH_FILE = priorAuthFile;
    await rm(dir, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
