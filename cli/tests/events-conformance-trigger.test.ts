/**
 * `--trigger-url` / `--trigger-body` for `mcpjam events conformance`: flag
 * validation (usage errors before any connection) and the POST behaviour
 * against a local HTTP server.
 */

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { MCPClientManager } from "@mcpjam/sdk";
import {
  buildConformanceTrigger as bindConformanceTrigger,
  parseConformanceTrigger,
  type ConformanceTriggerOptions,
  type ConformanceTriggerSettings,
} from "../src/lib/events-conformance-trigger.js";
import { errorOf, runCli } from "./support/task-cli-harness.js";

interface Seen {
  method?: string;
  contentType?: string;
  body: string;
}

async function startTarget(status: number): Promise<{ url: string; seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const server: Server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      seen.push({
        method: req.method,
        contentType: req.headers["content-type"],
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.statusCode = status;
      res.end("secret-response-body");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/trigger?token=abc`,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function collectors() {
  const statuses: string[] = [];
  const warnings: string[] = [];
  return {
    statuses,
    warnings,
    ctx: { status: (m: string) => statuses.push(m), warn: (m: string) => warnings.push(m) },
  };
}

const NO_CONNECTION = { manager: {} as MCPClientManager, serverId: "s" };

/** Parse once, then bind, the way the command does. */
function buildConformanceTrigger(
  options: ConformanceTriggerOptions,
  ctx: ReturnType<typeof collectors>["ctx"],
  connection: { manager: MCPClientManager; serverId: string },
  settings?: ConformanceTriggerSettings,
) {
  return bindConformanceTrigger(parseConformanceTrigger(options), ctx, connection, settings);
}

function assertConformanceTriggerOptions(options: ConformanceTriggerOptions): void {
  parseConformanceTrigger(options);
}

test("trigger flags: exclusive, body needs url, bad JSON, bad URL", () => {
  assert.throws(
    () => assertConformanceTriggerOptions({ triggerTool: "t", triggerUrl: "http://x.test/" }),
    /mutually exclusive/,
  );
  assert.throws(
    () => assertConformanceTriggerOptions({ triggerBody: "{}" }),
    /--trigger-body requires --trigger-url/,
  );
  assert.throws(
    () => assertConformanceTriggerOptions({ triggerTool: "t", triggerBody: "{}" }),
    /--trigger-body requires --trigger-url/,
  );
  assert.throws(
    () => assertConformanceTriggerOptions({ triggerUrl: "http://x.test/", triggerArgs: "{}" }),
    /--trigger-args requires --trigger-tool/,
  );
  assert.throws(
    () => assertConformanceTriggerOptions({ triggerUrl: "http://x.test/", triggerBody: "{nope" }),
    /--trigger-body/,
  );
  assert.throws(
    () => assertConformanceTriggerOptions({ triggerUrl: "http://x.test/", triggerBody: "[1]" }),
    /--trigger-body/,
  );
  assert.throws(
    () => assertConformanceTriggerOptions({ triggerUrl: "not a url" }),
    /--trigger-url is not a valid URL/,
  );
  assert.throws(
    () => assertConformanceTriggerOptions({ triggerUrl: "ftp://x.test/" }),
    /http or https/,
  );
  assert.doesNotThrow(() =>
    assertConformanceTriggerOptions({ triggerUrl: "http://localhost:3000/o", triggerBody: '{"a":1}' }),
  );
});

test("CLI rejects --trigger-tool with --trigger-url as a usage error before connecting", async () => {
  const run = await runCli([
    "events",
    "conformance",
    "--url",
    "http://127.0.0.1:1/mcp",
    "--trigger-tool",
    "t",
    "--trigger-url",
    "http://127.0.0.1:2/",
  ]);
  assert.equal(run.exitCode, 2, run.stderr);
  assert.match(JSON.stringify(errorOf(run)), /mutually exclusive/);
});

test("trigger URL POSTs the JSON body with a JSON content type", async () => {
  const target = await startTarget(200);
  try {
    const { ctx, warnings, statuses } = collectors();
    const trigger = buildConformanceTrigger(
      { triggerUrl: target.url, triggerBody: '{"total":150}' },
      ctx,
      NO_CONNECTION,
    )!;
    await trigger("order.created");
    assert.deepEqual(target.seen, [
      { method: "POST", contentType: "application/json", body: '{"total":150}' },
    ]);
    assert.deepEqual(warnings, []);
    // The query string (which can carry a token) is not echoed.
    assert.doesNotMatch(statuses.join("\n"), /token=abc/);
  } finally {
    await target.close();
  }
});

test("trigger URL with no body sends an empty POST and no content type", async () => {
  const target = await startTarget(204);
  try {
    const { ctx, warnings } = collectors();
    await buildConformanceTrigger({ triggerUrl: target.url }, ctx, NO_CONNECTION)!("e");
    assert.deepEqual(target.seen, [{ method: "POST", contentType: undefined, body: "" }]);
    assert.deepEqual(warnings, []);
  } finally {
    await target.close();
  }
});

test("trigger URL non-2xx warns with the status only and does not throw", async () => {
  const target = await startTarget(500);
  try {
    const { ctx, warnings } = collectors();
    await buildConformanceTrigger({ triggerUrl: target.url }, ctx, NO_CONNECTION)!("e");
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /returned HTTP 500/);
    assert.doesNotMatch(warnings[0]!, /secret-response-body|token=abc/);
  } finally {
    await target.close();
  }
});

test("trigger URL connection refused warns and does not throw", async () => {
  const target = await startTarget(200);
  const url = target.url;
  await target.close();
  const { ctx, warnings } = collectors();
  await buildConformanceTrigger({ triggerUrl: url }, ctx, NO_CONNECTION)!("e");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /--trigger-url .* failed/);
});

test("no trigger flags builds no trigger", () => {
  assert.equal(buildConformanceTrigger({}, collectors().ctx, NO_CONNECTION), undefined);
});
