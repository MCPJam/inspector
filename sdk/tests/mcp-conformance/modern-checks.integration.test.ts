/**
 * Phase 7 §15.3 — per-check coverage for the modern MUST set against fixtures
 * that exercise each requirement for real.
 *
 * The dual-era fixture (see `era.integration.test.ts`) proves the whole modern
 * set passes on a conforming server. This file targets the checks whose
 * evidence needs a server that actually DOES the thing: the MRTR fixture
 * requests input (undeclared-capability -32021), the logging fixture emits log
 * records (level-gated logging), and the cache fixture advertises a real TTL.
 *
 * Every raw rejection is asserted as TWO separate facts — the HTTP status from
 * the capture and the in-band JSON-RPC code — because the SDK delivers a 400
 * carrying a well-formed JSON-RPC error body in-band, so a single "it failed"
 * assertion cannot tell a transport rejection from a protocol error.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { toNodeHandler } from "@modelcontextprotocol/node";
import type { McpHttpHandler } from "@modelcontextprotocol/server";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
  type MCPConformanceResult,
} from "../../src/mcp-conformance/index.js";
import { scoreFromProtocolResult } from "../../src/conformance-score.js";
import { runConformance } from "../../src/conformance-run.js";
import { createMrtrFixtureHandler } from "../support/mrtr-fixture.js";
import {
  createLoggingFixtureHandler,
  EMIT_LOG_TOOL_NAME,
} from "../support/logging-fixture.js";
import {
  CACHE_FIXTURE_TTL_MS,
  createCacheFixtureHandler,
} from "../support/cache-fixture.js";

const MODERN = "2026-07-28" as const;

const closers: Array<() => Promise<void>> = [];

async function serve(handler: McpHttpHandler): Promise<string> {
  const httpServer = http.createServer(toNodeHandler(handler));
  await new Promise<void>((resolve) =>
    httpServer.listen(0, "127.0.0.1", resolve)
  );
  const { port } = httpServer.address() as AddressInfo;
  closers.push(
    () => new Promise<void>((resolve) => httpServer.close(() => resolve()))
  );
  return `http://127.0.0.1:${port}/mcp`;
}

function byId(checks: MCPCheckResult[], id: MCPCheckId): MCPCheckResult {
  const found = checks.find((check) => check.id === id);
  if (!found) {
    throw new Error(`check ${id} not found in results`);
  }
  return found;
}

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

describe("modern-undeclared-capability-error", () => {
  it("skips (never fails) when no inputRequiredProbe names a tool that asks for input", async () => {
    const serverUrl = await serve(createMrtrFixtureHandler());
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: ["modern-undeclared-capability-error"],
      checkTimeout: 10_000,
    }).run();

    const check = byId(result.checks, "modern-undeclared-capability-error");
    expect(check.status).toBe("skipped");
    expect(check.error?.message).toMatch(/inputRequiredProbe/);
  });

  it("proves the -32021 rejection when the probed tool needs an undeclared capability", async () => {
    const serverUrl = await serve(createMrtrFixtureHandler());
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: ["modern-undeclared-capability-error"],
      inputRequiredProbe: {
        toolName: "confirm",
        arguments: { topic: "conformance" },
      },
      checkTimeout: 10_000,
    }).run();

    const check = byId(result.checks, "modern-undeclared-capability-error");
    expect(check.status).toBe("passed");
    // Two separate facts: the HTTP status AND the in-band JSON-RPC code.
    expect(check.details).toMatchObject({
      httpStatus: 400,
      jsonRpcCode: -32021,
      probedTool: "confirm",
    });
  });
});

const LOG_LEVEL_CHECK = "modern-logs-require-log-level" as const;

/** The log level filtering advice, if the run produced it. */
function filteringAdvice(result: MCPConformanceResult) {
  return result.readiness?.find(
    (warning) => warning.id === "readiness-log-level-filtering"
  );
}

describe("modern logging conformance", () => {
  it.each(["2025-11-25", MODERN] as const)(
    "cannot run S005 when %s requires authentication",
    async (protocolVersion) => {
      const result = await new MCPConformanceTest({
        serverUrl: "http://127.0.0.1:1234/mcp",
        protocolVersion,
        fetchFn: async () =>
          new Response("Authentication required", { status: 401 }),
        checkIds: ["logging-capability-declared"],
        logProbe: { toolName: EMIT_LOG_TOOL_NAME },
        checkTimeout: 10_000,
      }).run();

      expect(
        byId(result.checks, "logging-capability-declared")
      ).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
    }
  );

  it("checks the logging capability through the managed client", async () => {
    const serverUrl = await serve(
      createLoggingFixtureHandler({ mode: "conforming" })
    );
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: ["logging-capability-declared"],
      logProbe: { toolName: EMIT_LOG_TOOL_NAME },
      checkTimeout: 10_000,
    }).run();

    expect(byId(result.checks, "logging-capability-declared")).toMatchObject({
      status: "passed",
      details: { probedTool: EMIT_LOG_TOOL_NAME, logMessageCount: 4 },
    });
  });

  it("checks the logging capability through the legacy client", async () => {
    const serverUrl = await serve(
      createLoggingFixtureHandler({ mode: "conforming" })
    );
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: "2025-11-25",
      checkIds: ["logging-capability-declared"],
      logProbe: { toolName: EMIT_LOG_TOOL_NAME },
      checkTimeout: 10_000,
    }).run();

    expect(byId(result.checks, "logging-capability-declared")).toMatchObject({
      status: "passed",
      details: { probedTool: EMIT_LOG_TOOL_NAME, logMessageCount: 4 },
    });
  });

  for (const protocolVersion of [MODERN, undefined]) {
    it(`uses per-request logging with ${
      protocolVersion ?? "auto-detected"
    } version`, async () => {
      const serverUrl = await serve(
        createLoggingFixtureHandler({ mode: "conforming" })
      );
      const calls: Array<{ method: string; level?: string }> = [];
      const fetchFn: typeof fetch = async (input, init) => {
        const body = JSON.parse(String(init?.body));
        calls.push({
          method: body.method,
          level: body.params?._meta?.["io.modelcontextprotocol/logLevel"],
        });
        return fetch(input, init);
      };
      const result = await new MCPConformanceTest({
        serverUrl,
        protocolVersion,
        fetchFn,
        checkIds: ["logging-set-level", LOG_LEVEL_CHECK],
        logProbe: { toolName: EMIT_LOG_TOOL_NAME },
        checkTimeout: 10_000,
      }).run();

      expect(result.protocolVersion).toBe(MODERN);
      expect(byId(result.checks, "logging-set-level")).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
      expect(byId(result.checks, LOG_LEVEL_CHECK)).toMatchObject({
        status: "passed",
        details: { logNotificationCount: 0, logNotificationCountWithLevel: 4 },
      });
      expect(filteringAdvice(result)).toBeUndefined();
      // The check's two calls run in order; the advice's runs beside them.
      expect(
        calls
          .filter((call) => call.method === "tools/call")
          .map((call) => call.level ?? "none")
          .sort()
      ).toEqual(["debug", "none", "warning"]);
      expect(calls.some((call) => call.method === "logging/setLevel")).toBe(
        false
      );
      expect(result.profile?.pendingCheckIds).toEqual([]);
      expect(result.passed).toBe(true);
    });
  }

  it("keeps logging/setLevel on legacy servers and skips the modern check and advice", async () => {
    const serverUrl = await serve(
      createLoggingFixtureHandler({ mode: "conforming" })
    );
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: "2025-11-25",
      checkIds: ["logging-set-level", LOG_LEVEL_CHECK],
      logProbe: { toolName: EMIT_LOG_TOOL_NAME },
      checkTimeout: 10_000,
    }).run();
    expect(byId(result.checks, "logging-set-level").status).toBe("passed");
    expect(byId(result.checks, LOG_LEVEL_CHECK)).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
    expect(filteringAdvice(result)).toBeUndefined();
    expect(result.passed).toBe(true);
  });

  it("fails a server that logs on a request carrying no log level", async () => {
    const serverUrl = await serve(createLoggingFixtureHandler());
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: [LOG_LEVEL_CHECK],
      logProbe: { toolName: EMIT_LOG_TOOL_NAME },
      checkTimeout: 10_000,
    }).run();
    const check = byId(result.checks, LOG_LEVEL_CHECK);
    expect(check.status).toBe("failed");
    expect(check.details).toMatchObject({ probedTool: EMIT_LOG_TOOL_NAME });
    expect(check.error?.message).toMatch(/no modern log level/);
    expect(result.passed).toBe(false);
  });

  it("advises, at no cost, when a server sends debug, info, or notice for warning", async () => {
    const serverUrl = await serve(
      createLoggingFixtureHandler({
        mode: "ignores-level",
        levels: ["debug", "info", "notice", "warning", "error"],
      })
    );
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: [LOG_LEVEL_CHECK],
      logProbe: { toolName: EMIT_LOG_TOOL_NAME },
      checkTimeout: 10_000,
    }).run();
    expect(filteringAdvice(result)).toMatchObject({
      specStrength: "MAY",
      informational: true,
      details: {
        requestedLogLevel: "warning",
        invalidOrLowerLevels: ["debug", "info", "notice"],
      },
    });
    expect(byId(result.checks, LOG_LEVEL_CHECK).status).toBe("passed");
    expect(
      scoreFromProtocolResult(result).advisories.map((advisory) => advisory.id)
    ).not.toContain("readiness-log-level-filtering");
  });

  it("asks for the picked level", async () => {
    const serverUrl = await serve(
      createLoggingFixtureHandler({
        mode: "ignores-level",
        levels: ["warning", "error"],
      })
    );
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: [LOG_LEVEL_CHECK],
      logProbe: { toolName: EMIT_LOG_TOOL_NAME, level: "error" },
      checkTimeout: 10_000,
    }).run();
    expect(filteringAdvice(result)?.details).toMatchObject({
      requestedLogLevel: "error",
      invalidOrLowerLevels: ["warning"],
    });
  });

  it("advises on a silent warning response even when the debug request produces logs", async () => {
    const serverUrl = await serve(
      createLoggingFixtureHandler({
        mode: "conforming",
        levels: ["debug", "info"],
      })
    );
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: [LOG_LEVEL_CHECK],
      logProbe: { toolName: EMIT_LOG_TOOL_NAME },
      checkTimeout: 10_000,
    }).run();
    expect(byId(result.checks, LOG_LEVEL_CHECK).status).toBe("passed");
    expect(filteringAdvice(result)).toMatchObject({
      informational: true,
      details: { logNotificationCount: 0 },
    });
    expect(filteringAdvice(result)?.message).toMatch(/^No logs came back/);
  });

  it("gives no advice for warning and every higher severity", async () => {
    const levels = [
      "warning",
      "error",
      "critical",
      "alert",
      "emergency",
    ] as const;
    const serverUrl = await serve(
      createLoggingFixtureHandler({ mode: "conforming", levels })
    );
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: [LOG_LEVEL_CHECK],
      logProbe: { toolName: EMIT_LOG_TOOL_NAME },
      checkTimeout: 10_000,
    }).run();
    expect(filteringAdvice(result)).toBeUndefined();
  });

  it("passes a supplied tool that sends no logs when asked, and advises", async () => {
    // Sending logs is a MAY (2026-07-28 logging.mdx: the server "MAY send
    // notifications/message"). The rule this check grades is that no log comes
    // without a level, and the silent call already showed that.
    const serverUrl = await serve(
      createLoggingFixtureHandler({ mode: "silent" })
    );
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: [LOG_LEVEL_CHECK],
      logProbe: { toolName: EMIT_LOG_TOOL_NAME },
      checkTimeout: 10_000,
    }).run();
    const check = byId(result.checks, LOG_LEVEL_CHECK);
    expect(check.status).toBe("passed");
    expect(check.error).toBeUndefined();
    expect(check.details).toMatchObject({
      logNotificationCount: 0,
      logNotificationCountWithLevel: 0,
    });
    expect(result.outcome).toBe("passed");
    // The advice is where a silent tool shows up, and it costs no points.
    expect(filteringAdvice(result)).toMatchObject({
      informational: true,
      details: { logNotificationCount: 0 },
    });
  });

  it("cannot run without a logProbe, and calls no tool for advice", async () => {
    const serverUrl = await serve(createLoggingFixtureHandler());
    const calls: string[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      calls.push(JSON.parse(String(init?.body)).method);
      return fetch(input, init);
    };
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: [LOG_LEVEL_CHECK],
      fetchFn,
      checkTimeout: 10_000,
    }).run();
    const check = byId(result.checks, LOG_LEVEL_CHECK);
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(check.error?.message).toMatch(/No logProbe configured/);
    expect(calls).not.toContain("tools/call");
    // The only selected check needs input, so nothing established a verdict.
    expect(result.outcome).toBe("incomplete");
    expect(filteringAdvice(result)).toBeUndefined();
  });

  for (const failAt of ["unrequested", "debug"] as const) {
    it(`${LOG_LEVEL_CHECK}: reports a tool error at ${failAt} as could-not-run`, async () => {
      const serverUrl = await serve(
        createLoggingFixtureHandler({ mode: "tool-error", failAt })
      );
      const result = await new MCPConformanceTest({
        serverUrl,
        protocolVersion: MODERN,
        checkIds: [LOG_LEVEL_CHECK],
        logProbe: { toolName: EMIT_LOG_TOOL_NAME },
        checkTimeout: 10_000,
      }).run();
      expect(byId(result.checks, LOG_LEVEL_CHECK)).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        details: { toolError: true },
      });
    });
  }

  it("gives no advice when the tool errors on the warning call", async () => {
    const serverUrl = await serve(
      createLoggingFixtureHandler({ mode: "tool-error", failAt: "warning" })
    );
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: [LOG_LEVEL_CHECK],
      logProbe: { toolName: EMIT_LOG_TOOL_NAME },
      checkTimeout: 10_000,
    }).run();
    expect(filteringAdvice(result)).toBeUndefined();
  });

  it("passes the configured logProbe through runConformance", async () => {
    const serverUrl = await serve(
      createLoggingFixtureHandler({ mode: "conforming" })
    );
    const report = await runConformance({
      server: { url: serverUrl },
      suites: ["protocol"],
      protocolVersion: MODERN,
      protocol: {
        checkIds: ["logging-set-level", LOG_LEVEL_CHECK],
        logProbe: { toolName: EMIT_LOG_TOOL_NAME },
        checkTimeout: 10_000,
      },
    });
    const cases = report.reports.protocol!.groups.flatMap(
      (group) => group.cases
    );
    expect(cases.find((test) => test.id === LOG_LEVEL_CHECK)?.status).toBe(
      "passed"
    );
    expect(report.outcome).toBe("passed");
  });
  it("reports a supplied silent tool as passed through runConformance", async () => {
    const serverUrl = await serve(
      createLoggingFixtureHandler({ mode: "silent" })
    );
    const report = await runConformance({
      server: { url: serverUrl },
      suites: ["protocol"],
      protocolVersion: MODERN,
      protocol: {
        checkIds: [LOG_LEVEL_CHECK],
        logProbe: { toolName: EMIT_LOG_TOOL_NAME },
        checkTimeout: 10_000,
      },
    });
    const cases = report.reports.protocol!.groups.flatMap(
      (group) => group.cases
    );
    const silent = cases.find((test) => test.id === LOG_LEVEL_CHECK);
    expect(silent?.status).toBe("passed");
    expect(silent?.error).toBeUndefined();
    expect(report.outcome).toBe("passed");
  });

  it("still fails a log on the request that asked for none", async () => {
    // The MUST side of the rule is unchanged by the silent-tool pass.
    const serverUrl = await serve(
      createLoggingFixtureHandler({ mode: "unrequested" })
    );
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: [LOG_LEVEL_CHECK],
      logProbe: { toolName: EMIT_LOG_TOOL_NAME },
      checkTimeout: 10_000,
    }).run();
    const check = byId(result.checks, LOG_LEVEL_CHECK);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toMatch(
      /for a request that carried no modern log level$/
    );
    expect(check.details?.logNotificationCount).toBeGreaterThan(0);
  });
});

describe("modern-cacheable-result-hints", () => {
  it("passes on a server whose cacheable results carry ttlMs and cacheScope", async () => {
    const serverUrl = await serve(createCacheFixtureHandler());
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: ["modern-cacheable-result-hints", "modern-result-type-present"],
      checkTimeout: 10_000,
    }).run();

    expect(byId(result.checks, "modern-cacheable-result-hints").status).toBe(
      "passed"
    );
    expect(
      byId(result.checks, "modern-cacheable-result-hints").details
    ).toMatchObject({
      cacheHints: {
        "tools/list": { ttlMs: CACHE_FIXTURE_TTL_MS, cacheScope: "public" },
      },
    });
    expect(byId(result.checks, "modern-result-type-present").status).toBe(
      "passed"
    );
  });
});
