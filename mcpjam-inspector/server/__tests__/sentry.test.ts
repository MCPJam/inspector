import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { init, send, onUncaughtExceptionIntegration } = vi.hoisted(() => ({
  init: vi.fn(),
  send: vi.fn(async (_envelope: unknown) => ({})),
  onUncaughtExceptionIntegration: vi.fn((options: unknown) => ({
    name: "OnUncaughtException",
    options,
  })),
}));
vi.mock("@sentry/node", () => ({ init, onUncaughtExceptionIntegration, makeNodeTransport: () => ({ send, flush: async () => true }) }));

import { initServerSentry } from "../sentry.js";

function lastConfig() {
  return init.mock.calls.at(-1)![0] as Record<string, any>;
}

describe("initServerSentry", () => {
  beforeEach(() => {
    init.mockClear();
    send.mockClear();
    // resolveEnvironment() reads these; pin them so the assertions don't
    // depend on the ambient CI shell.
    vi.stubEnv("ENVIRONMENT", "prod");
    vi.stubEnv("DO_NOT_TRACK", "");
    vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "");
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "");
    vi.stubEnv("SENTRY_ERROR_SAMPLE_RATE", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("initializes enabled by default", () => {
    initServerSentry();
    expect(lastConfig().enabled).toBe(true);
  });

  it.each(["DO_NOT_TRACK", "MCPJAM_TELEMETRY_DISABLED"])("drops an envelope when %s changes after initialization", async (name) => {
    initServerSentry();
    const transport = lastConfig().transport({});
    vi.stubEnv(name, "true");
    await transport.send([{}, [[{ type: "event" }, { message: "PRIVATE_SENTINEL" }]]]);
    expect(send).not.toHaveBeenCalled();
  });

  it("honors DO_NOT_TRACK=1", () => {
    vi.stubEnv("DO_NOT_TRACK", "1");
    initServerSentry();
    expect(lastConfig().enabled).toBe(false);
  });

  it("honors DO_NOT_TRACK=true", () => {
    vi.stubEnv("DO_NOT_TRACK", "true");
    initServerSentry();
    expect(lastConfig().enabled).toBe(false);
  });

  it("does not disable on other DO_NOT_TRACK values", () => {
    vi.stubEnv("DO_NOT_TRACK", "0");
    initServerSentry();
    expect(lastConfig().enabled).toBe(true);
  });

  it("takes environment from ENVIRONMENT", () => {
    vi.stubEnv("ENVIRONMENT", "staging");
    initServerSentry();
    expect(lastConfig().environment).toBe("staging");
  });

  it("tags deployment from the hosted-mode flag", () => {
    initServerSentry();
    expect(lastConfig().initialScope.tags.deployment).toBe("self_hosted");

    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    initServerSentry();
    expect(lastConfig().initialScope.tags.deployment).toBe("hosted");
  });

  it("keeps performance tracing off", () => {
    // This init lands on every self-hosted install at once; spans would
    // multiply the quota exposure of a change whose point is to see errors.
    initServerSentry();
    expect(lastConfig().tracesSampleRate).toBe(0);
  });

  it("captures all eligible errors unless the server opts out", async () => {
    const { saw } = await checkProperty(
      (draw) => {
        const rate = draw.pick([undefined, "0", " 0.0 ", "0.001", "0.25", "1"]);
        const dnt = draw.pick(["", "1", "true"]);
        const alias = draw.pick(["", "1", "true"]);
        vi.stubEnv("SENTRY_ERROR_SAMPLE_RATE", rate);
        vi.stubEnv("DO_NOT_TRACK", dnt);
        vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", alias);
        initServerSentry();
        const disabled = rate === "0" || rate === " 0.0 ";
        draw.saw(disabled || dnt || alias ? "off" : "full");
        expect(lastConfig().enabled).toBe(!dnt && !alias);
        expect(lastConfig().sampleRate).toBe(disabled ? 0 : 1);
        expect(lastConfig().tracesSampleRate).toBe(0);
      },
      { everyCase: true, maxCases: 54, maxMs: 100 },
    );
    expect(saw).toEqual({ off: 50, full: 4 });
  });

  it("falls back to full sampling when the rate is unparseable or out of range", () => {
    // A typo in an env var must not silently turn reporting off.
    // `" "` matters specifically: Number(" ") is 0, which would sample 0%.
    for (const bad of ["abc", "-1", "2", "", " ", "\t"]) {
      vi.stubEnv("SENTRY_ERROR_SAMPLE_RATE", bad);
      initServerSentry();
      expect(lastConfig().sampleRate).toBe(1);
    }
  });

  it("filters out the default OnUnhandledRejection integration", () => {
    initServerSentry();
    const result = (
      lastConfig().integrations as (d: { name: string }[]) => { name: string }[]
    )([
      { name: "OnUncaughtException" },
      { name: "OnUnhandledRejection" },
      { name: "Http" },
    ]);

    // index.ts owns unhandledRejection and deliberately swallows the MCP
    // SDK's routine "Connection closed" rejections.
    expect(result.map((i) => i.name)).not.toContain("OnUnhandledRejection");
    expect(result.map((i) => i.name)).toContain("Http");
  });

  it("forces the uncaught-exception exit even with our own listener", () => {
    // @sentry/node 8 only exits when no other uncaughtException listener is
    // registered — and server/index.ts registers one to mirror the crash into
    // Axiom. Without this flag a fatal error would be captured and then the
    // process would keep running in an undefined state.
    onUncaughtExceptionIntegration.mockClear();
    initServerSentry();
    const result = (
      lastConfig().integrations as (d: { name: string }[]) => { name: string }[]
    )([{ name: "OnUncaughtException" }, { name: "Http" }]);

    expect(onUncaughtExceptionIntegration).toHaveBeenCalledWith({
      exitEvenIfOtherHandlersAreRegistered: true,
    });
    // Exactly one, so the default is replaced rather than duplicated.
    expect(result.filter((i) => i.name === "OnUncaughtException")).toHaveLength(
      1,
    );
  });

  it("reconstructs only at transport send and rejects request content and attachment envelopes", async () => {
    initServerSentry();
    const config = lastConfig();
    expect(config.beforeSend).toBeUndefined();
    expect(config.beforeBreadcrumb).toBeUndefined();
    expect(config.sendDefaultPii).toBe(false);
    const transport = config.transport({});
    const unsafe = { message: "PRIVATE_SENTINEL", request: { data: "PRIVATE_SENTINEL" }, breadcrumbs: [{ category: "http", data: { url: "PRIVATE_SENTINEL" } }] };
    await transport.send([{ trace: "PRIVATE_SENTINEL" }, [
      [{ type: "event" }, { ...unsafe, exception: { values: [{ type: "TypeError", value: "PRIVATE_SENTINEL" }] } }],
      [{ type: "attachment" }, "PRIVATE_SENTINEL"],
    ]]);
    expect(send).toHaveBeenCalledOnce();
    const trace_id = "c".repeat(32);
    await transport.send([{}, [[{ type: "transaction" }, {
      ...unsafe,
      contexts: { trace: { trace_id, span_id: "a".repeat(16) } },
      spans: [{ trace_id, span_id: "b".repeat(16), description: "PRIVATE_SENTINEL" }],
    }]]]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(send.mock.calls)).not.toContain("PRIVATE_SENTINEL");
    expect(JSON.stringify(send.mock.calls)).toContain('"TypeError"');
    expect(JSON.stringify(send.mock.calls)).toContain('"unknown_operation"');
  });

  it("never sends a delivered token, with or without a Bearer prefix", async () => {
    initServerSentry();
    const token = "tok_EFTW41_SECRET_sentry";
    const transport = lastConfig().transport({});
    await transport.send([{}, [[{ type: "event" }, {
      message: token,
      exception: { values: [{ type: "TypeError", value: `upstream said ${token}` }] },
      extra: { message: token, detail: `Bearer ${token}` },
      breadcrumbs: [{ category: "console", message: token }],
    }]]]);
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.stringify(send.mock.calls)).not.toContain(token);
  });

  // The baked version is captured at module load (it has to stay a literal
  // `process.env.X` so esbuild's `define` can substitute it), so these two
  // re-import the module rather than stubbing after the fact.
  it("uses the release baked in at build time", async () => {
    vi.stubEnv("MCPJAM_INSPECTOR_VERSION", "2.34.0");
    vi.resetModules();
    const fresh = await import("../sentry.js");

    fresh.initServerSentry();
    expect(lastConfig().release).toBe("2.34.0");
  });

  it("falls back to npm_package_version when the define is absent (dev/tsx)", async () => {
    vi.stubEnv("MCPJAM_INSPECTOR_VERSION", "");
    vi.stubEnv("npm_package_version", "2.35.0-dev");
    vi.resetModules();
    const fresh = await import("../sentry.js");

    fresh.initServerSentry();
    expect(lastConfig().release).toBe("2.35.0-dev");
  });
});
