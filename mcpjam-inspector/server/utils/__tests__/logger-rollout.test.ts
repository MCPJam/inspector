import { enableMockTelemetry } from "../../test/support/mock-telemetry.js";
import { format } from "node:util";
import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

enableMockTelemetry();

const mocks = vi.hoisted(() => ({
  ingest: vi.fn(),
  capture: vi.fn(),
  event: vi.fn(),
  hosted: false,
}));
vi.mock("@axiomhq/js", () => ({
  Axiom: class {
    ingest = mocks.ingest;
    flush = async () => undefined;
  },
}));
vi.mock("@sentry/node", () => ({ captureException: mocks.capture }));
vi.mock("../../config.js", () => ({
  get HOSTED_MODE() { return mocks.hosted; },
}));
vi.mock("../request-logger.js", () => ({
  getSystemLogger: () => ({ event: mocks.event }),
}));

describe("logger rollout boundaries", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ENVIRONMENT", "test");
    vi.stubEnv("AXIOM_TOKEN", "test-token");
    vi.stubEnv("DO_NOT_TRACK", "");
    mocks.hosted = false;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    [undefined, undefined, "inspector-logs"],
    [undefined, "legacy", "legacy"],
    ["", "legacy", "legacy"],
    ["clean", "legacy", "clean"],
  ])("routes %s / %s to %s", async (clean, legacy, expected) => {
    vi.stubEnv("AXIOM_CLEAN_DATASET", clean);
    vi.stubEnv("AXIOM_DATASET", legacy);
    const { logger } = await import("../logger.js");
    logger.info("probe");
    expect(mocks.ingest.mock.calls[0][0]).toBe(expected);
  });

  it("starts canaries only in hosted mode", async () => {
    const timer = vi.spyOn(globalThis, "setInterval");
    const { startTelemetryCanary } = await import("../telemetry-canary.js");
    startTelemetryCanary()();
    expect(mocks.event).not.toHaveBeenCalled();
    expect(timer).not.toHaveBeenCalled();
    mocks.hosted = true;
    const stop = startTelemetryCanary();
    expect(mocks.event).toHaveBeenCalledWith("telemetry_canary", {});
    expect(timer).toHaveBeenCalledOnce();
    stop();
  });

  it("does not print canary rows in self-hosted installs", async () => {
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const { logger } = await import("../logger.js");
    logger.systemEvent("telemetry_canary", {
      event: "telemetry_canary", component: "process", environment: "test",
      timestamp: new Date().toISOString(), release: null, requestId: null,
      route: null, method: null, authType: "system",
    }, {});
    expect(output).not.toHaveBeenCalled();
  });

  it("keeps one strict hosted line per emission across console and telemetry gates", async () => {
    vi.stubEnv("AXIOM_CLEAN_DATASET", "receiver");
    const { logger } = await import("../logger.js");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { cases, saw } = await checkProperty(
      (draw) => {
        const hosted = draw.pick([true, false]);
        const failed = draw.pick([true, false]);
        const verbose = draw.pick([true, false]);
        const production = draw.pick([true, false]);
        const disabled = draw.pick([true, false]);
        mocks.hosted = hosted;
        vi.stubEnv("NODE_ENV", production ? "production" : "development");
        vi.stubEnv("VERBOSE_LOGS", String(verbose));
        vi.stubEnv("DO_NOT_TRACK", disabled ? "1" : "");
        log.mockClear();
        error.mockClear();
        mocks.ingest.mockClear();
        const event = failed ? "http.request.failed" : "http.request.completed";
        const context = {
          event,
          component: "http",
          environment: "test",
          timestamp: "2026-12-29T00:00:00Z",
          release: "3.37.1",
          requestId: "ab5fb35f-4604-4d5b-8724-fd2e69539cbe",
          route: "/api/web/servers/validate",
          method: "POST",
          authType: "unknown",
          sessionId: "private",
        } as const;
        // Formatting must never inspect or serialize the unchecked payload.
        const hidden = {
          id: 1n,
          toJSON() {
            throw new Error("private");
          },
        };
        const payload = {
          statusCode: failed ? 502 : 200,
          errorCode: "SERVER_UNREACHABLE",
          errorMessage: "private\n[event] forged %j",
          hidden,
        };
        for (let n = 0; n < 2; n++) logger.event(event, context, payload);
        const output = failed ? error : log;
        expect(failed ? log : error).not.toHaveBeenCalled();
        expect(mocks.ingest).toHaveBeenCalledTimes(disabled ? 0 : 2);
        const visible = verbose || !production;
        draw.saw(!visible ? "quiet" : hosted ? "compact" : "local");
        expect(output).toHaveBeenCalledTimes(visible ? 2 : 0);
        for (const [i, args] of output.mock.calls.entries()) {
          const prefix = `[event] ${event}`;
          expect(args[0]).toBe(prefix);
          const line = format(...args);
          expect(line).not.toContain("private");
          if (hosted) expect(line).not.toMatch(/[\r\n]/);
          else expect(typeof args[1]).toBe("object");
          const row = hosted
            ? JSON.parse(line.slice(prefix.length + 1))
            : args[1];
          expect(row).toMatchObject({
            event,
            statusCode: payload.statusCode,
            requestId: context.requestId,
          });
          if (!disabled)
            expect(mocks.ingest.mock.calls[i]).toEqual(["receiver", [row]]);
        }
      },
      { everyCase: true, maxCases: 32, maxMs: 1000 },
    );
    expect(cases).toBe(32);
    expect(saw).toEqual({ compact: 12, local: 12, quiet: 8 });
  });

  it("keeps the machine-readable canary separate and honors opt-out and embedded use", async () => {
    mocks.hosted = true;
    vi.stubEnv("VERBOSE_LOGS", "true");
    const { logger, silenceLoggerForEmbeddedUse } =
      await import("../logger.js");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const emit = () =>
      logger.systemEvent(
        "telemetry_canary",
        {
          event: "telemetry_canary",
          component: "process",
          environment: "test",
          timestamp: new Date().toISOString(),
          release: null,
          requestId: null,
          route: null,
          method: null,
          authType: "system",
        },
        {},
      );
    emit();
    expect(output).toHaveBeenCalledOnce();
    const row = JSON.parse(String(output.mock.calls[0][0]));
    expect(row).toMatchObject({
      event: "telemetry_canary",
      canaryRoute: "inspector",
    });
    expect(format(...log.mock.calls[0])).toBe(
      `[event] telemetry_canary ${JSON.stringify(row)}`,
    );
    vi.stubEnv("DO_NOT_TRACK", "1");
    emit();
    expect(output).toHaveBeenCalledOnce();
    expect(mocks.ingest).toHaveBeenCalledOnce();
    log.mockClear();
    vi.stubEnv("DO_NOT_TRACK", "");
    silenceLoggerForEmbeddedUse();
    emit();
    expect(log).not.toHaveBeenCalled();
    expect(output).toHaveBeenCalledOnce();
    expect(mocks.ingest).toHaveBeenCalledOnce();
  });
});
