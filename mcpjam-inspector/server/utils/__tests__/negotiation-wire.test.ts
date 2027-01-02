import { MCPClientManager } from "@mcpjam/sdk";
import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildStrictLogRow } from "../../../shared/strict-log.js";
import { logger } from "../logger.js";
import { negotiationTelemetryLogger } from "../negotiation-telemetry.js";

// Keep the real Axiom batch serializer. Stop before compression and transport.
const wire = vi.hoisted(() => new Array<string>());
vi.mock("@axiomhq/js", async (load) => {
  const { Axiom } = await load<typeof import("@axiomhq/js")>();
  return {
    Axiom: class extends Axiom {
      constructor() {
        super({ token: "fixture" });
        this.ingestRaw = async (_dataset, body) => {
          if (typeof body !== "string") throw new Error("expected NDJSON");
          const rows = body.split("\n");
          wire.push(...rows);
          return {
            ingested: rows.length,
            failed: 0,
            processedBytes: body.length,
            blocksCreated: 0,
            walLength: 0,
          };
        };
      }
    },
  };
});

beforeEach(() => {
  wire.length = 0;
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("ENVIRONMENT", "prod");
  vi.stubEnv("RAILWAY_GIT_COMMIT_SHA", "3.39.0");
  vi.stubEnv("DO_NOT_TRACK", "0");
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
  vi.stubEnv("AXIOM_TOKEN", "fixture");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const marker = "PRIVATE_FIXTURE";
const serverId = "x".repeat(32);
const event = "mcp.connection.negotiated";

it("keeps the primary failure through fallback, the system logger and NDJSON", async () => {
  const report = await checkProperty(
    async (draw) => {
      const [primary, cause, challenge] = draw.pick([
        // Discovery discards the challenge. Don't guess whether credentials were rejected.
        [401, "auth_required"],
        [401, "auth_required", `Bearer realm="${marker}"`],
        [
          401,
          "auth_required",
          `Bearer error="invalid_token", realm="${marker}"`,
        ],
        [403, "auth_denied"],
        [429, "http"],
        [503, "http"],
        ["ECONNRESET", "network"],
        ["ETIMEDOUT", "timeout"],
        ["opaque", "unknown"],
      ] as const);
      const fallback = draw.pick([primary === 401 ? 403 : 401, 405]);
      const calls: [string, number | string][] = [];
      const surface = draw.pick(["local-inspector", "hosted-direct"] as const);
      wire.length = 0;
      const manager = new MCPClientManager(
        {},
        {
          negotiationOutcomeLogger: negotiationTelemetryLogger(surface),
          baseFetch: async (input, init) => {
            const method =
              init?.method ?? (input instanceof Request ? input.method : "GET");
            const result = method === "GET" ? fallback : primary;
            calls.push([method, result]);
            if (typeof result === "number") {
              const header =
                method === "GET" && result === 401
                  ? `Bearer error="invalid_token", realm="${marker}"`
                  : challenge;
              return new Response(marker, {
                status: result,
                ...(header ? { headers: { "WWW-Authenticate": header } } : {}),
              });
            }
            throw Object.assign(new Error(marker), {
              code: result,
              status: 401,
            });
          },
        },
      );
      try {
        await expect(
          manager.connectToServer(serverId, {
            url: "https://fixture.invalid/mcp",
          }),
        ).rejects.toThrow();
      } finally {
        await manager.disconnectAllServers();
        await logger.flush();
      }
      // A 429 on the discovery probe triggers the legacy POST before SSE.
      expect(calls).toEqual([
        ["POST", primary],
        ...(primary === 429 ? [["POST", 429]] : []),
        ["GET", fallback],
      ]);
      expect(fallback).not.toBe(primary);
      expect(wire).toHaveLength(1);
      expect(JSON.parse(wire[0])).toEqual({
        event,
        surface,
        release: "3.39.0",
        environment: "prod",
        authType: "system",
        route: "unknown_route",
        userAgentFamily: "other",
        timestamp: expect.any(String),
        fingerprint: event + ":unknown_route:none:none:none",
        transport: "http",
        configuredMode: "auto",
        outcome: "failed",
        negotiationCause: cause,
        ...(typeof primary === "number" ? { negotiationStatus: primary } : {}),
      });
      expect(wire[0]).not.toContain(marker);
      draw.saw("conflictingFallback");
      if (challenge) draw.saw("challengeDropped");
      draw.saw(cause);
      draw.saw(surface);
    },
    { everyCase: true, maxCases: 36 },
  );
  expect(report.saw).toEqual({
    "local-inspector": 18,
    "hosted-direct": 18,
    conflictingFallback: 36,
    challengeDropped: 8,
    auth_required: 12,
    auth_denied: 4,
    http: 8,
    network: 4,
    timeout: 4,
    unknown: 4,
  });
});

it("reports a signalled cancellation or timeout even during SSE without changing the rejection", async () => {
  const report = await checkProperty(
    async (draw) => {
      const stopAt = draw.pick(["GET", "POST"]);
      const reason = draw.pick(["custom", "default", "timeout"]);
      const calls: string[] = [];
      const controller = new AbortController();
      wire.length = 0;
      const manager = new MCPClientManager(
        {},
        {
          negotiationOutcomeLogger: negotiationTelemetryLogger("hosted-direct"),
          baseFetch: async (input, init) => {
            const method =
              init?.method ?? (input instanceof Request ? input.method : "GET");
            calls.push(method);
            if (method !== stopAt) return new Response(marker, { status: 401 });
            controller.abort(
              reason === "timeout"
                ? new DOMException(marker, "TimeoutError")
                : reason === "custom"
                  ? new Error(marker + " timeout")
                  : undefined,
            );
            throw controller.signal.reason;
          },
        },
      );
      try {
        const connecting = manager.connectToServer(
          serverId,
          { url: "https://fixture.invalid/mcp" },
          { signal: controller.signal },
        );
        // Existing transport behavior. The combined SSE failure wraps the 401.
        if (stopAt === "GET")
          await expect(connecting).rejects.toMatchObject({
            name: "MCPAuthError",
            statusCode: 401,
          });
        else
          await expect(connecting).rejects.toMatchObject({
            name:
              reason === "timeout"
                ? "TimeoutError"
                : reason === "custom"
                  ? "Error"
                  : "AbortError",
          });
      } finally {
        await manager.disconnectAllServers();
        await logger.flush();
      }
      expect(calls).toEqual(stopAt === "POST" ? ["POST"] : ["POST", "GET"]);
      expect(wire).toHaveLength(1);
      const cause = reason === "timeout" ? "timeout" : "cancelled";
      expect(JSON.parse(wire[0])).toMatchObject({
        outcome: "failed",
        negotiationCause: cause,
      });
      expect(wire[0]).not.toContain("negotiationStatus");
      expect(wire[0]).not.toContain(marker);
      draw.saw(cause);
      draw.saw(stopAt);
    },
    { everyCase: true, maxCases: 6 },
  );
  expect(report.saw).toEqual({ cancelled: 4, timeout: 2, GET: 3, POST: 3 });
});

it("accepts only bounded event-specific evidence and keeps unrelated fields private", async () => {
  const result = await checkProperty(
    (draw) => {
      const status = draw.pick([399, 400, 404.1, 599, 600, NaN, "401", null]);
      const surface = draw.pick(["hosted-direct", "chat_v2", marker]);
      const outcome = draw.pick(["connected", "failed"]);
      const payload = {
        surface,
        outcome,
        serverId,
        failureClass: marker,
        negotiatedProtocolVersion: marker,
        failure: { cause: "http", status },
        negotiationStatus: 404,
        negotiationCause: "auth_denied",
        transport: "http",
        configuredMode: "legacy",
        negotiatedEra: "modern",
      };
      const row = buildStrictLogRow(event, {}, payload);
      const valid = status === 400 || status === 599;
      expect(row.surface).toBe(
        surface === "hosted-direct" ? surface : undefined,
      );
      expect(row.negotiationStatus).toBe(
        valid && outcome === "failed" ? status : undefined,
      );
      expect(row.negotiationCause).toBe(
        outcome === "connected" ? undefined : valid ? "http" : "unknown",
      );
      expect(row.negotiatedEra).toBe(
        outcome === "connected" ? "modern" : undefined,
      );
      expect(JSON.stringify(row)).not.toContain(marker);
      expect(row).not.toHaveProperty("serverId");
      const unrelated = buildStrictLogRow("process.vitals", {}, payload);
      expect(unrelated).not.toHaveProperty("negotiationCause");
      expect(unrelated).not.toHaveProperty("negotiationStatus");
      expect(unrelated.surface).not.toBe("hosted-direct");
      draw.saw(outcome);
      draw.saw(valid ? "valid" : "invalid");
    },
    { everyCase: true, maxCases: 48, maxMs: 100 },
  );
  expect(result.saw).toEqual({
    connected: 24,
    failed: 24,
    valid: 12,
    invalid: 36,
  });
});

it("keeps the connected era without leaking raw protocol metadata or stale failure evidence", async () => {
  negotiationTelemetryLogger("hosted-direct")({
    serverId,
    configuredMode: "auto",
    transport: "http",
    outcome: "connected",
    negotiatedEra: "modern",
    negotiatedProtocolVersion: marker,
    failureClass: marker,
    failure: { cause: "auth_required", status: 401 },
  });
  await logger.flush();
  expect(wire).toHaveLength(1);
  const row = JSON.parse(wire[0]);
  expect(row).toMatchObject({
    event,
    surface: "hosted-direct",
    configuredMode: "auto",
    transport: "http",
    outcome: "connected",
    negotiatedEra: "modern",
  });
  expect(row).not.toHaveProperty("negotiationCause");
  expect(row).not.toHaveProperty("negotiationStatus");
  expect(row).not.toHaveProperty("serverId");
  expect(wire[0]).not.toContain(marker);
});

it("honors either opt-out at emission even for a previously registered callback", async () => {
  const callbacks = {
    "local-inspector": negotiationTelemetryLogger("local-inspector"),
    "hosted-direct": negotiationTelemetryLogger("hosted-direct"),
  };
  const report = await checkProperty(
    async (draw) => {
      const disabled = draw.pick(["1", "true", "0", "false"]);
      const dnt = draw.pick(["0", "false", "1", "true"]);
      const surface = draw.pick(["hosted-direct", "local-inspector"] as const);
      const outcome = draw.pick(["failed", "connected"] as const);
      const optedOut =
        ["1", "true"].includes(disabled) || ["1", "true"].includes(dnt);
      wire.length = 0;
      vi.stubEnv("DO_NOT_TRACK", dnt);
      vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", disabled);
      callbacks[surface]({
        serverId,
        configuredMode: "auto",
        transport: "http",
        outcome,
      });
      // Flush after re-enabling so a queued event cannot hide behind an opt-out.
      vi.stubEnv("DO_NOT_TRACK", "0");
      vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
      await logger.flush();
      expect(wire).toHaveLength(optedOut ? 0 : 1);
      if (!optedOut)
        expect(JSON.parse(wire[0])).toMatchObject({ event, surface, outcome });
      draw.saw(optedOut ? "blocked" : "eligible");
      draw.saw(surface);
      draw.saw(outcome);
    },
    { everyCase: true, maxCases: 64 },
  );
  expect(report.saw).toEqual({
    blocked: 48,
    eligible: 16,
    "hosted-direct": 32,
    "local-inspector": 32,
    failed: 32,
    connected: 32,
  });
});

it("keeps the failed report if optional diagnostic evidence cannot be read", async () => {
  const send = negotiationTelemetryLogger("hosted-direct");
  const results = await checkProperty(
    async (draw) => {
      const field = draw.pick(["cause", "status", "failure", "ok"] as const);
      const status = draw.pick([429, 503]);
      const evidence = new Proxy(
        { cause: "http" as const, status },
        {
          getOwnPropertyDescriptor(target, name) {
            if (field === name) throw new Error(marker);
            return Reflect.getOwnPropertyDescriptor(target, name);
          },
        },
      );
      wire.length = 0;
      send({
        serverId,
        configuredMode: "auto",
        transport: "http",
        outcome: "failed",
        get failure() {
          if (field === "failure") throw new Error(marker);
          return evidence;
        },
      });
      await logger.flush();
      expect(wire).toHaveLength(1);
      const item = JSON.parse(wire[0]);
      expect(item).toMatchObject({
        event,
        outcome: "failed",
        surface: "hosted-direct",
        negotiationCause: field === "ok" ? "http" : "unknown",
      });
      if (field === "ok") expect(item.negotiationStatus).toBe(status);
      else expect(item).not.toHaveProperty("negotiationStatus");
      expect(wire[0]).not.toContain(marker);
      draw.saw(field);
    },
    { everyCase: true, maxCases: 8 },
  );
  expect(results.saw).toEqual({ cause: 2, status: 2, failure: 2, ok: 2 });
});

it("keeps a successful connection even if its optional era is unreadable", async () => {
  const send = negotiationTelemetryLogger("hosted-direct");
  const result = await checkProperty(
    async (draw) => {
      const era = draw.pick(["modern", "legacy"] as const);
      const transport = draw.pick(["stdio", "http"] as const);
      const broken = draw.pick([true, false]);
      wire.length = 0;
      send({
        serverId,
        transport,
        configuredMode: "auto",
        outcome: "connected",
        get negotiatedEra() {
          if (broken) throw new Error(marker);
          return era;
        },
      });
      await logger.flush();
      expect(wire).toHaveLength(1);
      const row = JSON.parse(wire[0]);
      expect(row).toMatchObject({ event, transport, outcome: "connected" });
      expect(row.negotiatedEra).toBe(broken ? undefined : era);
      expect(wire[0]).not.toContain(marker);
      draw.saw(broken ? "unreadable" : "intact");
    },
    { everyCase: true, maxCases: 8 },
  );
  expect(result.saw).toEqual({ unreadable: 4, intact: 4 });
});
