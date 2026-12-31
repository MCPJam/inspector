/**
 * `--trigger-url` / `--trigger-body` for `mcpjam events conformance`: flag
 * validation (usage errors before any connection) and the POST behaviour
 * against a local HTTP server.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { MCPClientManager } from "@mcpjam/sdk";
import {
  buildConformanceTrigger as bindConformanceTrigger,
  parseConformanceTrigger,
  type ConformanceTriggerOptions,
  type ConformanceTriggerSettings,
} from "../src/lib/events-conformance-trigger.js";
import { startEventsFixture } from "../../sdk/tests/support/events-fixture.js";
import { mintTestCertificate, trustingFetch } from "../../sdk/tests/support/events-tls.js";
import { errorOf, httpTarget, jsonOf, runCli } from "./support/task-cli-harness.js";

interface Seen {
  method?: string;
  contentType?: string;
  body: string;
}

async function startTarget(status: number): Promise<{ url: string; seen: Seen[]; headers: IncomingHttpHeaders[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const headers: IncomingHttpHeaders[] = [];
  const server: Server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      headers.push(req.headers);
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
    headers,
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

test("trigger URL non-2xx warns and reports the status only to the runner", async () => {
  const target = await startTarget(500);
  try {
    const { ctx, warnings } = collectors();
    await assert.rejects(buildConformanceTrigger({ triggerUrl: target.url }, ctx, NO_CONNECTION)!("e"), /HTTP 500/);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /returned HTTP 500/);
    assert.doesNotMatch(warnings[0]!, /secret-response-body|token=abc/);
  } finally {
    await target.close();
  }
});

test("trigger URL connection refused warns and reports the failure to the runner", async () => {
  const target = await startTarget(200);
  const url = target.url;
  await target.close();
  const { ctx, warnings } = collectors();
  await assert.rejects(buildConformanceTrigger({ triggerUrl: url }, ctx, NO_CONNECTION)!("e"), /failed/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /--trigger-url .* failed/);
});

test("no trigger flags builds no trigger", () => {
  assert.equal(buildConformanceTrigger({}, collectors().ctx, NO_CONNECTION), undefined);
});

// ---------------------------------------------------------------------------
// Secrets never reach the output
// ---------------------------------------------------------------------------

test("a URL with a username or password is rejected without echoing it", () => {
  for (const triggerUrl of ["http://alice:PWSECRET@127.0.0.1:1/x?token=QSECRET", "http://alice@127.0.0.1:1/x"]) {
    assert.throws(
      () => assertConformanceTriggerOptions({ triggerUrl }),
      (error: Error) => {
        assert.match(error.message, /must not contain a username or password/);
        assert.doesNotMatch(error.message, /PWSECRET|QSECRET|alice/);
        return true;
      },
    );
  }
});

test("an invalid URL error does not echo the raw value", () => {
  assert.throws(
    () => assertConformanceTriggerOptions({ triggerUrl: "http://u:PWSECRET@[bad/?token=QSECRET" }),
    (error: Error) => {
      assert.match(error.message, /--trigger-url is not a valid URL/);
      assert.doesNotMatch(error.message, /PWSECRET|QSECRET/);
      return true;
    },
  );
});

test("CLI rejects credentials in --trigger-url before connecting and does not print them", async () => {
  const run = await runCli([
    "events",
    "conformance",
    "--trigger-url",
    "http://user:PWSECRET@127.0.0.1:1/x?token=QSECRET",
    ...httpTarget("http://127.0.0.1:9/mcp"),
  ]);
  assert.equal(run.exitCode, 2, run.stderr);
  assert.doesNotMatch(run.stdout + run.stderr, /PWSECRET|QSECRET/);
});

test("connection refused warns with the error code and never the query string", async () => {
  const target = await startTarget(200);
  const url = target.url.replace("token=abc", "token=QSECRET");
  await target.close();
  const { ctx, warnings, statuses } = collectors();
  await assert.rejects(buildConformanceTrigger({ triggerUrl: url }, ctx, NO_CONNECTION)!("e"), /ECONNREFUSED/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /ECONNREFUSED/);
  assert.doesNotMatch(warnings.join("\n") + statuses.join("\n"), /QSECRET/);
});

test("non-2xx warns without the query string", async () => {
  const target = await startTarget(503);
  try {
    const { ctx, warnings, statuses } = collectors();
    const url = target.url.replace("token=abc", "token=QSECRET");
    await assert.rejects(buildConformanceTrigger({ triggerUrl: url }, ctx, NO_CONNECTION)!("e"), /HTTP 503/);
    assert.match(warnings[0]!, /HTTP 503/);
    assert.doesNotMatch(warnings.join("\n") + statuses.join("\n"), /QSECRET/);
  } finally {
    await target.close();
  }
});

// ---------------------------------------------------------------------------
// Redirects, timeout, cleanup
// ---------------------------------------------------------------------------

for (const status of [301, 302, 303, 307, 308]) {
  test(`a ${status} redirect warns, is not followed and is not success`, async () => {
    const landing = await startTarget(200);
    const redirecting = createServer((req, res) => {
      req.resume();
      res.statusCode = status;
      res.setHeader("location", landing.url);
      res.end();
    });
    await new Promise<void>((resolve) => redirecting.listen(0, "127.0.0.1", resolve));
    const { port } = redirecting.address() as AddressInfo;
    try {
      const { ctx, warnings } = collectors();
      await assert.rejects(buildConformanceTrigger(
        { triggerUrl: `http://127.0.0.1:${port}/go?token=QSECRET`, triggerBody: '{"a":1}' },
        ctx,
        NO_CONNECTION,
      )!("e"), /does not follow redirects/);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0]!, new RegExp(`HTTP ${status}`));
      assert.match(warnings[0]!, /does not follow redirects/);
      assert.doesNotMatch(warnings[0]!, /QSECRET|token=abc/);
      assert.deepEqual(landing.seen, [], "the redirect target must not be requested");
    } finally {
      await new Promise<void>((resolve) => redirecting.close(() => resolve()));
      await landing.close();
    }
  });
}

test("a hung endpoint times out with the configured limit", async () => {
  const hung = createServer(() => {
    // Never respond.
  });
  await new Promise<void>((resolve) => hung.listen(0, "127.0.0.1", resolve));
  const { port } = hung.address() as AddressInfo;
  try {
    const { ctx, warnings } = collectors();
    await assert.rejects(buildConformanceTrigger(
      { triggerUrl: `http://127.0.0.1:${port}/x` },
      ctx,
      NO_CONNECTION,
      { timeoutMs: 100 },
    )!("e"), /timed out after 100ms/);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /timed out after 100ms/);
  } finally {
    hung.closeAllConnections();
    await new Promise<void>((resolve) => hung.close(() => resolve()));
  }
});

test("a rejected body cancel does not turn a successful trigger into a failure", async () => {
  const target = await startTarget(200);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    const response = new Response("ok", { status: 200 });
    Object.defineProperty(response, "body", {
      value: { cancel: () => Promise.reject(new Error("cancel failed")) },
    });
    return response;
  }) as typeof fetch;
  try {
    const { ctx, warnings } = collectors();
    await buildConformanceTrigger({ triggerUrl: target.url }, ctx, NO_CONNECTION)!("e");
    assert.deepEqual(warnings, []);
  } finally {
    globalThis.fetch = realFetch;
    await target.close();
  }
});

// ---------------------------------------------------------------------------
// --trigger-tool (moved into this module)
// ---------------------------------------------------------------------------

test("trigger tool calls the tool with the parsed args and warns on isError or a throw", async () => {
  const calls: Array<{ serverId: string; tool: string; args: unknown }> = [];
  let mode: "ok" | "isError" | "throw" = "ok";
  const manager = {
    executeTool: async (serverId: string, tool: string, args: unknown) => {
      calls.push({ serverId, tool, args });
      if (mode === "throw") throw new Error("boom");
      return mode === "isError" ? { isError: true } : {};
    },
  } as unknown as MCPClientManager;
  const { ctx, warnings, statuses } = collectors();
  const trigger = buildConformanceTrigger(
    { triggerTool: "make_order", triggerArgs: '{"total":150}' },
    ctx,
    { manager, serverId: "srv" },
  )!;
  await trigger("order.created");
  assert.deepEqual(calls, [{ serverId: "srv", tool: "make_order", args: { total: 150 } }]);
  assert.match(statuses[0]!, /Triggering order\.created with tool make_order/);
  assert.deepEqual(warnings, []);
  mode = "isError";
  await assert.rejects(trigger("order.created"), /isError/);
  assert.match(warnings[0]!, /make_order returned isError: true/);
  mode = "throw";
  await assert.rejects(trigger("order.created"), /failed/);
  assert.match(warnings[1]!, /make_order failed: boom/);
});

// ---------------------------------------------------------------------------
// Through the real CLI
// ---------------------------------------------------------------------------

function writeCertificate(): { dir: string; cert: string; key: string } {
  const certificate = mintTestCertificate();
  const dir = mkdtempSync(path.join(tmpdir(), "mcpjam-trigger-url-"));
  const cert = path.join(dir, "cert.pem");
  const key = path.join(dir, "key.pem");
  writeFileSync(cert, certificate.cert);
  writeFileSync(key, certificate.key, { mode: 0o600 });
  return { dir, cert, key };
}

const DELIVERY_CHECKS = [
  "events-delivery-signature",
  "events-webhook-id-equals-event-id",
  "events-subscription-id-header",
  "events-delivery-content-type",
  "events-delivery-body-size",
];

/**
 * Runs `mcpjam events conformance` with --trigger-url pointing at a local
 * endpoint that makes the events fixture emit an event, the way a real
 * upstream trigger would. The delivery checks only pass if the CLI wired the
 * trigger into the runner.
 */
async function conformanceViaTriggerUrl(bodyFlag: (dir: string) => { args: string[]; input?: string }) {
  const files = writeCertificate();
  const fixture = await startEventsFixture({ deliveryFetch: trustingFetch(mintTestCertificate()) });
  const bodies: string[] = [];
  const trigger = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      bodies.push(Buffer.concat(chunks).toString("utf8"));
      fixture
        .emit("comment.created", { document_id: "doc_c", comment_id: "c1", text: "conformance" })
        .then(() => {
          res.statusCode = 204;
          res.end();
        });
    });
  });
  await new Promise<void>((resolve) => trigger.listen(0, "127.0.0.1", resolve));
  const { port } = trigger.address() as AddressInfo;
  try {
    const body = bodyFlag(files.dir);
    const run = await runCli(
      [
        "events",
        "conformance",
        "--event-args",
        'comment.created={"document_id":"doc_c"}',
        "--tls-cert",
        files.cert,
        "--tls-key",
        files.key,
        "--trigger-url",
        `http://127.0.0.1:${port}/emit`,
        ...body.args,
        ...httpTarget(fixture.url),
      ],
      body.input,
    );
    return { run, bodies };
  } finally {
    trigger.closeAllConnections();
    await new Promise<void>((resolve) => trigger.close(() => resolve()));
    await fixture.close();
    rmSync(files.dir, { recursive: true, force: true });
  }
}

function assertDeliveryChecksPassed(run: { exitCode: number; stdout: string; stderr: string }) {
  assert.equal(run.exitCode, 0, run.stderr);
  const result = jsonOf(run) as { outcome: string; checks: Array<{ id: string; status: string }> };
  assert.equal(result.outcome, "passed");
  for (const id of DELIVERY_CHECKS) {
    assert.equal(result.checks.find((check) => check.id === id)?.status, "passed", id);
  }
}

test("--trigger-url through the CLI makes the fixture emit, so the delivery checks run and pass", async () => {
  const { run, bodies } = await conformanceViaTriggerUrl(() => ({ args: [] }));
  assertDeliveryChecksPassed(run);
  assert.ok(bodies.length >= 1, "the trigger endpoint was called");
  assert.ok(bodies.every((body) => body === ""));
});

test("--trigger-body - reads the body from stdin", async () => {
  const { run, bodies } = await conformanceViaTriggerUrl(() => ({
    args: ["--trigger-body", "-"],
    input: '{"total":150}',
  }));
  assertDeliveryChecksPassed(run);
  assert.ok(bodies.length >= 1);
  assert.ok(bodies.every((body) => body === '{"total":150}'));
});

test("--trigger-body @file reads the body from a file", async () => {
  const { run, bodies } = await conformanceViaTriggerUrl((dir) => {
    const file = path.join(dir, "body.json");
    writeFileSync(file, '{"total":7}');
    return { args: ["--trigger-body", `@${file}`] };
  });
  assertDeliveryChecksPassed(run);
  assert.ok(bodies.length >= 1);
  assert.ok(bodies.every((body) => body === '{"total":7}'));
});

test("--trigger-tool with --trigger-args - still reads stdin once and connects", async () => {
  const fixture = await startEventsFixture({});
  try {
    const run = await runCli(
      [
        "events",
        "conformance",
        "--checks",
        "events-capability-declared",
        "--trigger-tool",
        "any_tool",
        "--trigger-args",
        "-",
        ...httpTarget(fixture.url),
      ],
      '{"a":1}',
    );
    assert.doesNotMatch(run.stderr, /stdin was already consumed/);
    assert.equal(run.exitCode, 0, run.stderr);
  } finally {
    await fixture.close();
  }
});

// ---------------------------------------------------------------------------
// --trigger-header
// ---------------------------------------------------------------------------

const HSECRET = "HSECRET-bearer-value";

test("--trigger-header sends every header, repeated flag included, on each POST", async () => {
  const target = await startTarget(200);
  try {
    const { ctx, warnings } = collectors();
    const trigger = buildConformanceTrigger(
      {
        triggerUrl: target.url,
        triggerBody: '{"a":1}',
        triggerHeader: [`Authorization: Bearer ${HSECRET}`, "X-Api-Key:  k-123 ", "X-Tenant: acme"],
      },
      ctx,
      NO_CONNECTION,
    )!;
    await trigger("one");
    await trigger("two");
    assert.equal(target.headers.length, 2);
    for (const received of target.headers) {
      assert.equal(received.authorization, `Bearer ${HSECRET}`);
      assert.equal(received["x-api-key"], "k-123");
      assert.equal(received["x-tenant"], "acme");
      assert.equal(received["content-type"], "application/json");
    }
    assert.deepEqual(warnings, []);
  } finally {
    await target.close();
  }
});

test("--trigger-header works with no body and adds no content type", async () => {
  const target = await startTarget(204);
  try {
    const { ctx } = collectors();
    await buildConformanceTrigger(
      { triggerUrl: target.url, triggerHeader: ["X-Api-Key: k"] },
      ctx,
      NO_CONNECTION,
    )!("e");
    assert.equal(target.headers[0]!["x-api-key"], "k");
    assert.equal(target.headers[0]!["content-type"], undefined);
  } finally {
    await target.close();
  }
});

test("a user content-type header replaces the JSON default, whatever its case", async () => {
  const target = await startTarget(200);
  try {
    const { ctx } = collectors();
    await buildConformanceTrigger(
      {
        triggerUrl: target.url,
        triggerBody: '{"a":1}',
        triggerHeader: ["Content-Type: application/vnd.example+json"],
      },
      ctx,
      NO_CONNECTION,
    )!("e");
    assert.deepEqual(target.seen, [
      { method: "POST", contentType: "application/vnd.example+json", body: '{"a":1}' },
    ]);
  } finally {
    await target.close();
  }
});

test("--trigger-header without --trigger-url is a usage error", async () => {
  assert.throws(
    () => assertConformanceTriggerOptions({ triggerHeader: ["A: b"] }),
    /--trigger-header requires --trigger-url/,
  );
  assert.throws(
    () => assertConformanceTriggerOptions({ triggerTool: "t", triggerHeader: ["A: b"] }),
    /--trigger-header requires --trigger-url/,
  );
  const run = await runCli([
    "events",
    "conformance",
    "--trigger-tool",
    "t",
    "--trigger-header",
    `Authorization: ${HSECRET}`,
    ...httpTarget("http://127.0.0.1:9/mcp"),
  ]);
  assert.equal(run.exitCode, 2, run.stderr);
  assert.match(JSON.stringify(errorOf(run)), /--trigger-header requires --trigger-url/);
  assert.doesNotMatch(run.stdout + run.stderr, new RegExp(HSECRET));
});

test("a malformed --trigger-header is a usage error that does not echo the value", async () => {
  for (const entry of [`no-separator-${HSECRET}`, `: ${HSECRET}`, `Bad Name: ${HSECRET}`, `X-Ok: ${HSECRET}\nInjected: 1`]) {
    assert.throws(
      () => assertConformanceTriggerOptions({ triggerUrl: "http://x.test/", triggerHeader: [entry] }),
      (error: Error) => {
        assert.match(error.message, /--trigger-header \(entry 1\)/);
        assert.doesNotMatch(error.message, new RegExp(HSECRET));
        return true;
      },
    );
  }
  const run = await runCli([
    "events",
    "conformance",
    "--trigger-url",
    "http://127.0.0.1:1/x",
    "--trigger-header",
    `no-separator-${HSECRET}`,
    ...httpTarget("http://127.0.0.1:9/mcp"),
  ]);
  assert.equal(run.exitCode, 2, run.stderr);
  assert.doesNotMatch(run.stdout + run.stderr, new RegExp(HSECRET));
});

test("--trigger-header values never appear on success, non-2xx, connection refused or timeout", async () => {
  const header = [`Authorization: Bearer ${HSECRET}`];
  const outputs: string[] = [];
  const run = async (triggerUrl: string, settings?: ConformanceTriggerSettings) => {
    const { ctx, warnings, statuses } = collectors();
    try {
      await buildConformanceTrigger({ triggerUrl, triggerHeader: header }, ctx, NO_CONNECTION, settings)!("e");
    } catch (error) {
      outputs.push(String(error));
    }
    outputs.push(...warnings, ...statuses);
    return warnings;
  };

  const ok = await startTarget(200);
  const bad = await startTarget(503);
  const refused = await startTarget(200);
  const refusedUrl = refused.url;
  await refused.close();
  const hung = createServer(() => {});
  await new Promise<void>((resolve) => hung.listen(0, "127.0.0.1", resolve));
  const { port } = hung.address() as AddressInfo;
  try {
    assert.deepEqual(await run(ok.url), []);
    assert.match((await run(bad.url))[0]!, /HTTP 503/);
    assert.match((await run(refusedUrl))[0]!, /ECONNREFUSED/);
    assert.match((await run(`http://127.0.0.1:${port}/x`, { timeoutMs: 100 }))[0]!, /timed out/);
  } finally {
    hung.closeAllConnections();
    await new Promise<void>((resolve) => hung.close(() => resolve()));
    await ok.close();
    await bad.close();
  }
  assert.ok(outputs.length > 4, "the cases must have produced output to check");
  assert.doesNotMatch(outputs.join("\n"), new RegExp(HSECRET));
});

test("messages show only the URL origin, so a token in the path is never printed", async () => {
  const target = await startTarget(503);
  try {
    const { ctx, warnings, statuses } = collectors();
    const url = target.url.replace("/trigger?token=abc", "/hooks/PSECRET");
    await assert.rejects(buildConformanceTrigger({ triggerUrl: url }, ctx, NO_CONNECTION)!("e"), /HTTP 503/);
    assert.equal(target.seen.length, 1);
    assert.match(warnings[0]!, /HTTP 503/);
    assert.match(statuses[0]!, /POST http:\/\/127\.0\.0\.1:\d+\.\.\./);
    assert.doesNotMatch(warnings.join("\n") + statuses.join("\n"), /PSECRET|hooks/);
  } finally {
    await target.close();
  }
});

test("an empty --trigger-url is a usage error, not a run with no trigger", async () => {
  assert.throws(() => assertConformanceTriggerOptions({ triggerUrl: "" }), /--trigger-url must not be empty/);
  assert.throws(
    () => assertConformanceTriggerOptions({ triggerUrl: "", triggerTool: "make_order" }),
    /--trigger-url must not be empty/,
  );
});

test("a repeated --trigger-header name replaces the earlier value, as with --header", async () => {
  const target = await startTarget(200);
  try {
    const { ctx } = collectors();
    await buildConformanceTrigger(
      { triggerUrl: target.url, triggerHeader: ["Authorization: Bearer first", "authorization: Bearer second"] },
      ctx,
      NO_CONNECTION,
    )!("e");
    assert.equal(target.headers[0]!.authorization, "Bearer second");
  } finally {
    await target.close();
  }
});
