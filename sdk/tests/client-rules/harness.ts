/**
 * Shared helpers for the client spec-rule tests in this folder.
 *
 * Every test here is named after one rule in `rules.ts` and marked with the
 * rule's spec level (see `levels.ts`), as `C003 [MUST] <what it proves>`.
 * Each test checks exactly what its rule says, no more and no less. A rule is
 * accounted for in one of three ways:
 *
 * - `ruleTest`: a test that proves our client follows the rule. When the setup
 *   did not make the client do the thing the rule is about, the test skips
 *   with "not exercised" (see `exercised`) instead of passing or failing.
 * - `coveredBy`: a test elsewhere proves exactly this rule and nothing more;
 *   this only checks that the test still exists.
 * - `mayRule`: a MAY only permits something, so there is nothing a client can
 *   break. Reported as skipped, with what MCPJam does.
 *
 * Rules checked across many conformance checks use a "wire corpus" instead:
 * every mapped check runs once against a fake server, each request the client
 * sends is recorded and tagged with the check that sent it, and the test
 * asserts that no check breaks the rule (`expectNoViolations`).
 *
 * Rules MCPJam breaks have no test of the broken behavior here. They are
 * listed in `rules-coverage.unit.test.ts`, each as a todo: `BROKEN_TODAY` (no
 * passing test at all), `BROKEN_ON_ANOTHER_PATH` (only the path that works is
 * tested) and `DELIBERATE_DEVIATIONS` (MCPJam departs from the rule on
 * purpose). Their tests come back once each is fixed.
 * `rules-coverage.unit.test.ts` reads these files and fails if any other rule
 * in the catalog is not accounted for, or a rule has no spec level.
 */

import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { toNodeHandler } from "@modelcontextprotocol/node";
import ts from "typescript";
import { expect, it, type TestContext } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
  type MCPConformanceConfig,
  type MCPConformanceResult,
} from "../../src/mcp-conformance/index.js";
import {
  startConformanceMockServer,
  type ConformanceMockRequest,
} from "../mock-servers/conformance-mcp-server.js";
import { levelOf } from "./levels.js";
import type { ClientRuleId } from "./rules.js";

const SDK_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// ---------------------------------------------------------------------------
// Naming tests after rules
// ---------------------------------------------------------------------------

export function ruleName(id: ClientRuleId, label: string): string {
  return `${id} [${levelOf(id)}] ${label}`;
}

type TestBody = (context: TestContext) => unknown;

export function ruleTest(
  id: ClientRuleId,
  label: string,
  fn: TestBody,
  timeout?: number
): void {
  it(ruleName(id, label), fn, timeout);
}

/**
 * Skip the running test with "not exercised" when the setup did not make the
 * client do the thing the rule is about. No verdict either way: the rule was
 * not observed.
 */
export function exercised(
  context: TestContext,
  happened: boolean,
  what: string
): void {
  context.skip(!happened, `not exercised: ${what}`);
}

/** One call in a test file, as the TypeScript parser sees it. */
export interface DeclaredCall {
  /** `it`, `test`, `ruleTest`, `coveredBy`, `mayRule`, … (`.each(…)` counts as its base). */
  callee: string;
  /** The first argument's text; for a template literal, the text before its first `${}`. */
  title: string;
  /** False for a template literal with substitutions: `title` is only its start. */
  exact: boolean;
}

/** Members that keep a test or suite active. Any other (`skip`, `todo`, `skipIf`, `runIf`, `fails`, …) does not. */
const ACTIVE_MEMBERS = new Set([
  "each",
  "for",
  "only",
  "concurrent",
  "sequential",
]);

/** The test APIs whose inactive forms hide everything they wrap. */
const TEST_APIS = new Set(["describe", "suite", "it", "test"]);

/**
 * The calls a file really makes whose first argument is a string. Comments,
 * other string literals, skipped, todo or conditional tests and suites
 * (`it.skip`, `it.todo`, `it.skipIf(…)`, `describe.skip`), and anything
 * declared inside one of those, do not count.
 */
export function declaredCalls(
  source: string,
  file = "test.ts"
): DeclaredCall[] {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true
  );
  const calls: DeclaredCall[] = [];
  // The callee's base name, and whether every member on the way keeps it
  // active: `it.each([...])` is ("it", true), `it.skipIf(x)` is ("it", false).
  const calleeOf = (
    expression: ts.Expression
  ): { name: string; active: boolean } | undefined => {
    if (ts.isIdentifier(expression)) {
      return { name: expression.text, active: true };
    }
    // it.each([...])("title", …)
    if (ts.isCallExpression(expression)) return calleeOf(expression.expression);
    if (ts.isPropertyAccessExpression(expression)) {
      const base = calleeOf(expression.expression);
      return (
        base && {
          name: base.name,
          active: base.active && ACTIVE_MEMBERS.has(expression.name.text),
        }
      );
    }
    return undefined;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = calleeOf(node.expression);
      // A skipped, todo or conditional test or suite: nothing in it counts.
      if (callee && !callee.active && TEST_APIS.has(callee.name)) return;
      const first = node.arguments[0];
      if (callee?.active && first) {
        if (
          ts.isStringLiteral(first) ||
          ts.isNoSubstitutionTemplateLiteral(first)
        ) {
          calls.push({ callee: callee.name, title: first.text, exact: true });
        } else if (ts.isTemplateExpression(first)) {
          calls.push({
            callee: callee.name,
            title: first.head.text,
            exact: false,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return calls;
}

/** `file` is relative to the sdk folder; `testName` must be the title of an `it` or `test` call in it. */
export function coveredBy(
  id: ClientRuleId,
  file: string,
  testName: string
): void {
  it(`${ruleName(id, "is proven by an existing test")}: ${file} › ${testName}`, () => {
    const declared = declaredCalls(
      readFileSync(resolve(SDK_ROOT, file), "utf8"),
      file
    ).filter((call) => call.callee === "it" || call.callee === "test");
    expect(
      declared.some((call) =>
        call.exact
          ? call.title === testName
          : call.title.length > 0 && testName.startsWith(call.title)
      ),
      `${file} no longer declares the test "${testName}"`
    ).toBe(true);
  });
}

/** A MAY: nothing a client can break. `note` says what MCPJam does. */
export function mayRule(id: ClientRuleId, note: string): void {
  if (levelOf(id) !== "MAY") {
    throw new Error(`${id} is ${levelOf(id)}, not MAY`);
  }
  it.skip(`${ruleName(id, "nothing to break: a MAY only permits")}. ${note}`, () => {});
}

// ---------------------------------------------------------------------------
// The wire corpus
// ---------------------------------------------------------------------------

/** One HTTP request the client sent, tagged with the check that sent it. */
export interface WireRequest {
  check: string;
  httpMethod: string;
  /** Path only. */
  path: string;
  /** The request target as sent: path and query. */
  target: string;
  /** Lowercase names; a repeated header is joined with ", ". */
  headers: Record<string, string>;
  /** The parsed JSON-RPC message, when the request carried one. */
  body?: unknown;
  startedAt: number;
  /**
   * Fetch-side only: when the exchange ended. For a streamed (SSE) answer,
   * when the stream ended or was closed; otherwise when the answer arrived.
   */
  endedAt?: number;
  /** For an `initialize` that opened a session: the id the server minted. */
  mintedSessionId?: string;
  responseContentType?: string;
  /** Fetch-side only: the parsed body of a JSON (not streamed) response. */
  responseJson?: unknown;
  /** Fetch-side only: when the client aborted the request. */
  abortedAt?: number;
  /** Fetch-side only: when the client cancelled a streamed answer it was reading. */
  cancelledAt?: number;
  /**
   * Fetch-side only: when the server finished its answer. For a streamed
   * (SSE) answer, when its stream reached the end; otherwise when it arrived.
   */
  serverEndedAt?: number;
}

export interface JsonRpcView {
  method?: string;
  hasId: boolean;
  id?: unknown;
  params?: Record<string, unknown>;
}

/** The JSON-RPC message a request carried, or undefined for none (or a batch). */
export function rpcOf(request: WireRequest): JsonRpcView | undefined {
  const body = request.body;
  if (!body || typeof body !== "object" || Array.isArray(body))
    return undefined;
  const message = body as Record<string, unknown>;
  return {
    method: typeof message.method === "string" ? message.method : undefined,
    hasId: Object.prototype.hasOwnProperty.call(message, "id"),
    id: message.id,
    params:
      message.params && typeof message.params === "object"
        ? (message.params as Record<string, unknown>)
        : undefined,
  };
}

export function rpcMethodOf(request: WireRequest): string | undefined {
  return rpcOf(request)?.method;
}

/** A JSON-RPC request (it has an id), as opposed to a notification or a response. */
export function isRpcRequest(request: WireRequest): boolean {
  const rpc = rpcOf(request);
  return rpc?.method !== undefined && rpc.hasId;
}

/**
 * For each check, the first request (or session) that breaks a rule.
 * `judge` returns a short description of the break, or undefined.
 */
export function violationsByCheck<T extends { check: string }>(
  items: readonly T[],
  judge: (item: T) => string | undefined
): Map<string, string> {
  const found = new Map<string, string>();
  for (const item of items) {
    if (found.has(item.check)) continue;
    const problem = judge(item);
    if (problem) found.set(item.check, problem);
  }
  return found;
}

/** No check may break the rule. On a failure the message shows one example per breaking check. */
export function expectNoViolations(found: Map<string, string>): void {
  expect(
    [...found.keys()].sort(),
    `breaking checks, one example each:\n${JSON.stringify(Object.fromEntries(found), null, 2)}`
  ).toEqual([]);
}

function headersToRecord(
  headers: Headers | ConformanceMockRequest["headers"]
): Record<string, string> {
  const out: Record<string, string> = {};
  if (headers instanceof Headers) {
    headers.forEach((value, name) => {
      out[name.toLowerCase()] = value;
    });
    return out;
  }
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    out[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

function parseJson(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** A legacy session as the server saw it: the opening initialize and what followed on it. */
export interface WireSession {
  id: string;
  check: string;
  initialize: WireRequest;
  /** Later requests carrying the session id, in arrival order. */
  requests: WireRequest[];
}

export function sessionsOf(requests: readonly WireRequest[]): WireSession[] {
  const sessions = new Map<string, WireSession>();
  for (const request of requests) {
    if (request.mintedSessionId) {
      sessions.set(request.mintedSessionId, {
        id: request.mintedSessionId,
        check: request.check,
        initialize: request,
        requests: [],
      });
    }
  }
  for (const request of requests) {
    const id = request.headers["mcp-session-id"];
    if (id) sessions.get(id)?.requests.push(request);
  }
  return [...sessions.values()];
}

export interface CheckRun {
  result: MCPConformanceResult;
  check: MCPCheckResult | undefined;
}

/** Run one check through the real conformance runner. */
export async function runOneCheck(
  checkId: string,
  config: Omit<MCPConformanceConfig, "checkIds">
): Promise<CheckRun> {
  const result = await new MCPConformanceTest({
    readinessIds: [],
    checkTimeout: 5_000,
    __suppressTelemetry: true,
    ...config,
    checkIds: [checkId as MCPCheckId],
  }).run();
  return {
    result,
    check: result.checks.find((check) => check.id === checkId),
  };
}

export interface LegacyCorpus {
  requests: WireRequest[];
  sessions: WireSession[];
  runs: Map<string, CheckRun>;
}

/**
 * Run each check once, one after another, against a fresh legacy mock server
 * (stateful sessions, real localhost port) and record every request the server
 * received. Recording on the server side sees the localhost security checks
 * too, which use `node:http` and skip any `fetch` the runner is given.
 *
 * A request carrying a session id is tagged with the check that opened that
 * session; anything else with the check running when it arrived.
 */
export async function buildLegacyCorpus(
  checks: readonly string[],
  options: {
    protocolVersion?: MCPConformanceConfig["protocolVersion"];
    server?: Omit<
      Parameters<typeof startConformanceMockServer>[0] & object,
      "onRequest"
    >;
    config?: Omit<
      MCPConformanceConfig,
      "checkIds" | "serverUrl" | "protocolVersion"
    >;
  } = {}
): Promise<LegacyCorpus> {
  const received: Array<{ check: string; record: ConformanceMockRequest }> = [];
  let current = "";
  const server = await startConformanceMockServer({
    ...options.server,
    onRequest: (record) => received.push({ check: current, record }),
  });
  const runs = new Map<string, CheckRun>();
  try {
    for (const check of checks) {
      current = check;
      runs.set(
        check,
        await runOneCheck(check, {
          serverUrl: server.url,
          ...(options.protocolVersion
            ? { protocolVersion: options.protocolVersion }
            : {}),
          ...options.config,
        })
      );
    }
    current = "";
    // Let the closes a run fires and forgets (a DELETE, a stream abort) land
    // before the records are read. Read BEFORE stopping the server: stopping
    // closes every socket, which would hide whether the client closed them.
    await new Promise((settle) => setTimeout(settle, 150));
    const owner = new Map<string, string>();
    for (const { check, record } of received) {
      if (record.mintedSessionId) owner.set(record.mintedSessionId, check);
    }
    const requests = received.map(({ check, record }): WireRequest => {
      const headers = headersToRecord(record.headers);
      const session = headers["mcp-session-id"];
      return {
        check: (session && owner.get(session)) || check,
        httpMethod: record.method,
        path: new URL(record.url, "http://server.invalid").pathname,
        target: record.url,
        headers,
        body: record.body,
        startedAt: record.startedAt,
        mintedSessionId: record.mintedSessionId,
        responseContentType: record.responseContentType,
      };
    });
    return { requests, sessions: sessionsOf(requests), runs };
  } finally {
    await server.stop();
  }
}

/**
 * Requests whose stream is still open. Node holds the signal a `Request` copies
 * only weakly: once the request itself is collected, an abort no longer reaches
 * the connection, and the server keeps the stream open.
 */
const streaming = new Set<Request>();

/**
 * A `fetch` that records each request it sends (tagged with `check()`) before
 * handing it to `inner`. For socket-free fixtures such as `createFixtureHandler`.
 */
export function recordingFetch(
  inner: (request: Request) => Promise<Response>,
  sink: WireRequest[],
  check: () => string
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const text = request.body ? await request.clone().text() : "";
    const url = new URL(request.url);
    const entry: WireRequest = {
      check: check(),
      httpMethod: request.method,
      path: url.pathname,
      target: `${url.pathname}${url.search}`,
      headers: headersToRecord(request.headers),
      body: parseJson(text),
      startedAt: performance.now(),
    };
    sink.push(entry);
    request.signal.addEventListener(
      "abort",
      () => {
        entry.abortedAt = performance.now();
      },
      { once: true }
    );
    let response: Response;
    try {
      response = await inner(request);
    } catch (error) {
      entry.endedAt = performance.now();
      throw error;
    }
    entry.responseContentType =
      response.headers.get("content-type") ?? undefined;
    if (entry.responseContentType?.includes("application/json")) {
      entry.responseJson = await response
        .clone()
        .json()
        .catch(() => undefined);
    }
    if (
      !entry.responseContentType?.includes("text/event-stream") ||
      !response.body
    ) {
      entry.endedAt = performance.now();
      entry.serverEndedAt = entry.endedAt;
      return response;
    }
    // A streamed answer is still outstanding until its stream ends, so follow
    // the body: note when it ends, and whether the client closed it.
    const reader = response.body.getReader();
    streaming.add(request);
    const finish = () => {
      streaming.delete(request);
      entry.endedAt ??= performance.now();
    };
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            entry.serverEndedAt = performance.now();
            finish();
            controller.close();
          } else {
            controller.enqueue(value);
          }
        } catch (error) {
          finish();
          controller.error(error);
        }
      },
      async cancel(reason) {
        entry.cancelledAt = performance.now();
        finish();
        await reader.cancel(reason);
      },
    });
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}

/**
 * C029: the POST body is exactly one JSON-RPC message. 2025-11-25 allows a
 * request, notification or response; 2026-07-28 only a request or notification.
 */
export function judgeOneMessage(
  request: WireRequest,
  allowResponses: boolean
): string | undefined {
  const body = request.body;
  if (Array.isArray(body)) return "sent a JSON array (batch)";
  if (!body || typeof body !== "object") {
    return body === undefined
      ? "sent no JSON-RPC message"
      : `sent ${JSON.stringify(body).slice(0, 40)}`;
  }
  const message = body as Record<string, unknown>;
  if (message.jsonrpc !== "2.0") return "not a JSON-RPC 2.0 message";
  // JSON-RPC does not forbid other members on a request, so a method makes
  // it a request (or a notification) whatever else it carries.
  if (typeof message.method === "string") return undefined;
  const hasResult = "result" in message;
  const hasError = "error" in message;
  if ("id" in message && (hasResult || hasError)) {
    // A response carries "either the result or error" (2025-11-25
    // basic/index.mdx); JSON-RPC 2.0 says never both.
    if (hasResult && hasError)
      return "sent a response with both result and error";
    return allowResponses ? undefined : "sent a JSON-RPC response";
  }
  return "not a request, notification or response";
}

/**
 * The client closed this request while the server still had it open: it
 * aborted the request or cancelled the streamed answer before the server
 * ended it. A close after the server already ended the answer (clean-up)
 * does not count.
 */
export function closedByClient(request: WireRequest): boolean {
  const closes = [request.abortedAt, request.cancelledAt].filter(
    (at): at is number => at !== undefined
  );
  if (closes.length === 0) return false;
  return (
    request.serverEndedAt === undefined ||
    Math.min(...closes) < request.serverEndedAt
  );
}

export interface FetchCorpus {
  requests: WireRequest[];
  runs: Map<string, CheckRun>;
}

/** Checks whose probes dial `node:http` directly, so they never use `fetchFn`. */
const NODE_HTTP_CHECKS = /^localhost-host-/;

/**
 * Run each check once against an in-process handler, recording at the fetch
 * seam. A check that dials `node:http` itself (the localhost security checks)
 * runs against the same handler served on a real localhost port instead, and
 * its requests are recorded as the server receives them.
 */
export async function buildFetchCorpus(
  checks: readonly string[],
  handler: { fetch: (request: Request) => Promise<Response> },
  config: Omit<MCPConformanceConfig, "checkIds" | "serverUrl" | "fetchFn">
): Promise<FetchCorpus> {
  const requests: WireRequest[] = [];
  const runs = new Map<string, CheckRun>();
  for (const check of checks) {
    if (NODE_HTTP_CHECKS.test(check)) {
      runs.set(check, await runOnRealPort(check, handler, config, requests));
      continue;
    }
    runs.set(
      check,
      await runOneCheck(check, {
        serverUrl: "http://localhost/mcp",
        fetchFn: recordingFetch(
          (request) => handler.fetch(request),
          requests,
          () => check
        ),
        ...config,
      })
    );
  }
  return { requests, runs };
}

/** Serve `handler` on a real localhost port, record what it receives, and run one check against it. */
async function runOnRealPort(
  check: string,
  handler: { fetch: (request: Request) => Promise<Response> },
  config: Omit<MCPConformanceConfig, "checkIds" | "serverUrl" | "fetchFn">,
  sink: WireRequest[]
): Promise<CheckRun> {
  const record = recordingFetch(
    (request) => handler.fetch(request),
    sink,
    () => check
  );
  const server = http.createServer(
    toNodeHandler({ fetch: (request) => record(request) })
  );
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  try {
    return await runOneCheck(check, {
      serverUrl: `http://127.0.0.1:${port}/mcp`,
      ...config,
    });
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}

/** Two requests overlap in time (both outstanding at once). */
export function overlaps(a: WireRequest, b: WireRequest): boolean {
  const aEnd = a.endedAt ?? Number.POSITIVE_INFINITY;
  const bEnd = b.endedAt ?? Number.POSITIVE_INFINITY;
  return a.startedAt < bEnd && b.startedAt < aEnd;
}
