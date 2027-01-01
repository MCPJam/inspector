import { checkProperty } from "@mcpjam/testing/property";
import { describe, expect, it } from "vitest";
import {
  buildLegacyLogRow,
  buildStrictLogRow,
  strictLogFieldRule,
} from "../strict-log";
import catalog from "../telemetry-catalog.generated.json";
import { expectTelemetryFields } from "./explain-telemetry";

describe("strict log boundary", () => {
  it("groups list-tools failures by the logger template without a server identifier", () => {
    const row = buildLegacyLogRow("Failed to list tools for server PRIVATE", {
      serverId: "PRIVATE",
      statusCode: 503,
    });
    expect(row).toMatchObject({
      message: "Failed to list tools for server {}",
      event: expect.stringMatching(/^log\.[0-9a-f]{16}$/),
      statusCode: 503,
    });
    expect(JSON.stringify(row)).not.toContain("PRIVATE");
  });

  it("retains only complete static fragments and never the interpolations", async () => {
    const result = await checkProperty(
      (draw) => {
        const value = "PRIVATE" + draw.many(30, () => draw.pick(["a", "\n", "}", " ", "ms"])).join("");
        const complete = draw.pick([true, false]);
        const level = draw.pick(["debug", "warn", "error", "info"]);
        const allowed = complete && level !== "debug";
        draw.saw(allowed ? "known" : "unknown");
        if (complete && level === "debug") draw.saw("debugOverlap");
        const message = `[harness][snapshot] save ${value} in ${value}${complete ? "ms" : "s!"}`;
        const row = buildLegacyLogRow(message, { level });
        if (allowed) {
          expect(row.message).toBe("[harness][snapshot] save {} in {}ms");
        } else {
          expect(row.event).toBe("log.unknown");
          expect(row).not.toHaveProperty("message");
        }
        expect(JSON.stringify(row)).not.toContain("PRIVATE");
      },
      { runs: 100, seed: 2644, maxMs: 100 },
    );
    expect(result.saw.debugOverlap).toBeGreaterThan(0);
    expect(result.saw.known).toBeGreaterThan(0);
    expect(result.saw.unknown).toBeGreaterThan(0);
  });

  it("keeps only bounded admission diagnostics", () => {
    const fields = { admissionReason: "admission_inactive", admissionPhase: "renew", leaseState: "expired" };
    expect(buildStrictLogRow("http.request.completed", fields)).toMatchObject(fields);
    expect(buildStrictLogRow("http.request.failed", { admissionReason: "private text" })).not.toHaveProperty("admissionReason");
  });
  it.each([
    "timeout",
    "transport_failed",
    "model_failed",
    "model_reported_missing",
  ])(
    "retains the bounded swarm setup reason %s",
    (setupReason) => {
      const row = buildLegacyLogRow(
        "[swarm.runner] target worker failed; finalizing its attempts",
        { setupReason },
      );
      expect(row.setupReason).toBe(setupReason);
    },
  );
  it("omits arbitrary text from the swarm setup reason", () => {
    const row = buildLegacyLogRow(
      "[swarm.runner] target worker failed; finalizing its attempts",
      { setupReason: "PRIVATE_SENTINEL" },
    );
    expect(row).not.toHaveProperty("setupReason");
  });
  it("retains a catalogued error slug and drops any other text", () => {
    const failed =
      "[swarm.runner] target worker failed; finalizing its attempts";
    expect(
      buildLegacyLogRow(failed, { slug: "transport/econnrefused" }).slug,
    ).toBe("transport/econnrefused");
    expect(
      buildLegacyLogRow(failed, { slug: "PRIVATE_SENTINEL" }),
    ).not.toHaveProperty("slug");
  });

  it.each(["fetch_failed", "invalid_catalog"])(
    "retains a catalog refresh failure with bounded reason %s and warning level",
    (reason) => {
      const row = buildStrictLogRow(
        "model_catalog.refresh.failed",
        {},
        {
          reason,
          level: "error",
          url: "PRIVATE_SENTINEL",
          error: "PRIVATE_SENTINEL",
        },
      );
      expect(row).toMatchObject({
        event: "model_catalog.refresh.failed",
        level: "warn",
        reason,
      });
      expect(JSON.stringify(row)).not.toContain("PRIVATE_SENTINEL");
    },
  );
  it.each(["startup", "PRIVATE_SENTINEL", undefined])(
    "omits a reason outside the catalog-refresh enum: %s",
    (reason) => {
      const row = buildStrictLogRow(
        "model_catalog.refresh.failed",
        {},
        { reason },
      );
      expect(row).toMatchObject({
        event: "model_catalog.refresh.failed",
        level: "warn",
      });
      expect(row).not.toHaveProperty("reason");
    },
  );
  it("retains the exact payment refusal only on its billing failure event", () => {
    const context = { reason: "payment_not_confirmed" };
    const payload = { errorCode: "agent_billing_rejected" };
    expect(buildStrictLogRow("route.operation.failed", context, payload))
      .toMatchObject({ ...context, ...payload });
    for (const [event, reason, code] of [
      ["http.request.failed", "payment_not_confirmed", "agent_billing_rejected"],
      ["route.operation.failed", "payment_not_confirmed", "unknown"],
      ["route.operation.failed", "PRIVATE_SENTINEL", "agent_billing_rejected"],
    ]) {
      expect(buildStrictLogRow(event, { reason }, { errorCode: code }))
        .not.toHaveProperty("reason");
    }
  });


  it("retains catalogued source messages while dropping runtime text", () => {
    const message = "[host-runtime-config] network error";
    expect(catalog.messages).toContain(message);
    expect(buildLegacyLogRow(message, {}, new Error("PRIVATE_SENTINEL"))).toMatchObject({
      event: expect.stringMatching(/^log\.[0-9a-f]{16}$/), message,
    });
    const injected = buildLegacyLogRow(`${message} PRIVATE_SENTINEL`, {});
    expect(injected.event).toBe("log.unknown");
    expect(injected).not.toHaveProperty("message");
  });

  it.each(["chat.session.persist.failed", "chat.session.persist.skipped"])(
    "keeps the chat surface on %s",
    (log) => {
      // Under `origin` these values were dropped: that name is the ErrorOrigin
      // enum. Also fails if `chatOrigin` goes back to the `ChatOrigin` alias,
      // which the catalog generator cannot read.
      expectTelemetryFields(
        { log, payload: { sourceType: "direct", chatOrigin: "playground" } },
        ["sourceType", "chatOrigin"],
      );
    },
  );
  it("keeps the ingest's status on a failed chat save", () => {
    // A streamed turn's context already holds the route's 200, and context
    // wins over the payload, so the ingest's status needs its own name.
    const sample = {
      log: "chat.session.persist.failed",
      context: { statusCode: 200 },
      payload: { failureKind: "http_error", ingestStatusCode: 503 },
    };
    expect(expectTelemetryFields(sample, ["ingestStatusCode"])).toMatchObject({
      statusCode: 200,
      ingestStatusCode: 503,
    });
  });
  it("keeps a deployment name and host only from server context", () => {
    const deployment = {
      deploymentName: "pr-8030",
      deploymentHost: "mcp-inspector-pr-8030.up.railway.app",
    };
    expect(
      buildStrictLogRow("http.request.completed", deployment),
    ).toMatchObject(deployment);
    const fromPayload = buildStrictLogRow(
      "http.request.completed",
      {},
      deployment,
    );
    expect(fromPayload).not.toHaveProperty("deploymentName");
    expect(fromPayload).not.toHaveProperty("deploymentHost");
  });
  it("drops a deployment name or host that is not one", () => {
    const row = buildStrictLogRow("http.request.completed", {
      deploymentName: "pr-1 PRIVATE_SENTINEL",
      deploymentHost: "https://user:pass@example.com/path",
    });
    expect(row).not.toHaveProperty("deploymentName");
    expect(row).not.toHaveProperty("deploymentHost");
  });
  it("retains the typed unattested-IP containment signal", () => {
    expect(buildStrictLogRow("llm_spend_unattested_ip_pooled", { environment: "prod" }))
      .toMatchObject({ event: "llm_spend_unattested_ip_pooled", environment: "prod" });
  });
  it("keeps the shutdown drain's outcome and remaining-work counts", () => {
    const payload = {
      drainMs: 25000,
      drainClamped: true,
      drained: false,
      waitedMs: 25001,
      inFlightAtStart: 9,
      remainingClaimedJobs: 1,
      remainingEvalRuns: 2,
      remainingSwarmRuns: 3,
      remainingDoorbells: 4,
      remainingQuickRuns: 5,
    };
    expect(
      buildStrictLogRow("server.shutdown.drain", {}, payload),
    ).toMatchObject({ event: "server.shutdown.drain", ...payload });
  });
  it("marks an internally minted Inspector canary route", () => {
    expect(
      buildStrictLogRow(
        "telemetry_canary",
        {},
        { canaryRoute: "private", canaryId: "private" },
      ),
    ).toMatchObject({
      event: "telemetry_canary",
      canaryRoute: "inspector",
      route: "inspector",
      canaryId: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });
  it("preserves finite harness health dimensions without legacy prose", () => {
    const row = buildLegacyLogRow(
      "[harness][timing] claim=1ms PRIVATE_SENTINEL",
      {
        harnessId: "codex",
        harnessBakeExpected: "baked",
        harnessBakeOnBox: "present",
        harnessBootstrap: "installed",
        origin: "mcpjam",
        harnessRecipeIdentity: "PRIVATE_SENTINEL",
      },
    );
    expect(row).toMatchObject({
      event: "harness.timing",
      harnessId: "codex",
      harnessBakeExpected: "baked",
      harnessBakeOnBox: "present",
      harnessBootstrap: "installed",
      origin: "mcpjam",
    });
    expect(JSON.stringify(row)).not.toContain("PRIVATE_SENTINEL");
    expect(
      buildLegacyLogRow("[harness][timing][local] PRIVATE_SENTINEL", {}).event,
    ).toBe("log.unknown");
    expect(
      buildLegacyLogRow("[harness][bootstrap] turn=failed PRIVATE_SENTINEL", {
        harnessTurn: "failed",
      }),
    ).toMatchObject({ event: "harness.bootstrap", harnessTurn: "failed" });
    expect(
      buildLegacyLogRow(
        "[harness] turn failed",
        {},
        new TypeError("PRIVATE_SENTINEL"),
      ),
    ).toMatchObject({ event: "harness.turn.failed", errorClass: "TypeError" });
  });
  it("retains full mounted templates and rejects concrete customer paths", () => {
    expect(
      buildStrictLogRow(
        "http.request.failed",
        { method: "POST", route: "/api/web/chat-v2" },
        { statusCode: 500 },
      ),
    ).toMatchObject({
      route: "/api/web/chat-v2",
      errorClass: "UnknownError",
      errorCode: "unknown",
    });
    expect(
      buildStrictLogRow("http.request.failed", {
        method: "POST",
        route: "/api/web/private-customer-path",
      }),
    ).toMatchObject({ route: "unknown_route" });
  });
  it("preserves catalog diagnostics and rejects prose and payload context overrides", () => {
    const sentinel = "PRIVATE_SENTINEL";
    const row = buildStrictLogRow(
      "http.request.failed",
      {
        route: "/api/web/*",
        environment: "prod",
        method: "POST",
        requestId: "ab5fb35f-4604-4d5b-8724-fd2e69539cbe",
      },
      {
        statusCode: 500,
        durationMs: 24,
        credentialPresented: true,
        message: sentinel,
        userAgent: sentinel,
        route: sentinel,
        requestId: sentinel,
      },
      new TypeError(sentinel),
    );
    expect(JSON.stringify(row)).not.toContain(sentinel);
    expect(row).toMatchObject({
      event: "http.request.failed",
      errorClass: "TypeError",
      knownError: true,
      statusCode: 500,
      durationMs: 24,
      credentialPresented: true,
      environment: "prod",
    });
  });
  it("fails closed for unknown event names, paths, enums and nonfinite numbers", () => {
    expect(catalog.events).toContain("http.request.failed");
    const row = buildStrictLogRow(
      "PRIVATE_SENTINEL",
      { route: "/PRIVATE_SENTINEL", environment: "PRIVATE_SENTINEL" },
      { durationMs: Infinity, statusCode: -1 },
    );
    expect(row).toMatchObject({ event: "log.unknown", route: "unknown_route" });
    expect(row).not.toHaveProperty("durationMs");
    expect(JSON.stringify(row)).not.toContain("PRIVATE_SENTINEL");
  });
  it("names a dependency error class and keeps an unlisted one unknown", () => {
    const named = (name: string) =>
      Object.assign(new Error("PRIVATE_SENTINEL"), { name });
    expect(
      buildStrictLogRow("http.request.failed", {}, {}, named("McpError")),
    ).toMatchObject({ errorClass: "McpError", knownError: true });
    expect(
      buildStrictLogRow(
        "http.request.failed",
        {},
        {},
        named("PRIVATE_SENTINEL"),
      ),
    ).toMatchObject({ errorClass: "UnknownError", knownError: false });
  });
  it("copies Convex IDs from the server's context and never from a payload", () => {
    const [org, project, server, forged] = ["org", "project", "server", "forged"]
      .map((seed) => seed.padEnd(32, "0"));
    const payload = { orgId: forged, projectId: forged, serverId: forged };
    expect(
      buildStrictLogRow(
        "mcp.tool.execution.failed",
        { orgId: org, projectId: project, serverId: server, sessionId: server },
        payload,
      ),
    ).toMatchObject({ orgId: org, projectId: project, serverId: server });
    for (const context of [
      {},
      { orgId: null, projectId: null, serverId: null },
      { orgId: forged.toUpperCase(), projectId: `${project}0`, serverId: 7 },
      { orgId: `PRIVATE_SENTINEL ${org}` },
    ]) {
      const row = buildStrictLogRow("mcp.tool.execution.failed", context, payload);
      for (const key of ["orgId", "projectId", "serverId", "sessionId"])
        expect(row).not.toHaveProperty(key);
      expect(JSON.stringify(row)).not.toContain("PRIVATE_SENTINEL");
    }
  });
  it("takes no ID from a legacy row's context, harness rows included", () => {
    const ids = { orgId: "org".padEnd(32, "0"), projectId: "p".padEnd(32, "0") };
    for (const message of ["[harness][timing] claim=1ms", "[harness] turn failed"]) {
      const row = buildLegacyLogRow(message, { ...ids, harnessId: "codex" });
      expect(row).toMatchObject({ harnessId: "codex" });
      expect(row).not.toHaveProperty("orgId");
      expect(row).not.toHaveProperty("projectId");
    }
  });
  it("drops fields named after Object.prototype members instead of throwing", () => {
    const fields = JSON.parse(
      '{"toString":"x","constructor":"ok","hasOwnProperty":1,"valueOf":true,"__proto__":"x"}',
    );
    for (const key of Object.keys(fields))
      expect(strictLogFieldRule(key)).toBeUndefined();
    const row = buildStrictLogRow("http.request.failed", fields, fields);
    for (const key of Object.keys(fields))
      expect(Object.hasOwn(row, key)).toBe(false);
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
    expect(buildLegacyLogRow("[harness] turn failed", fields)).toMatchObject({
      event: "harness.turn.failed",
    });
  });
  it("retains bounded empty-step diagnostics on route.operation.failed and drops invalid values", () => {
    const valid = buildStrictLogRow(
      "route.operation.failed",
      {},
      {
        finishReason: "stop",
        outputTokens: 50,
        emptyStepCause: "output_tokens_positive",
        raw: "PRIVATE_SENTINEL",
      },
    );
    expect(valid).toMatchObject({
      event: "route.operation.failed",
      finishReason: "stop",
      outputTokens: 50,
      emptyStepCause: "output_tokens_positive",
    });
    expect(JSON.stringify(valid)).not.toContain("PRIVATE_SENTINEL");

    const invalid = buildStrictLogRow(
      "route.operation.failed",
      {},
      {
        finishReason: "PRIVATE_SENTINEL",
        outputTokens: -5,
        emptyStepCause: "PRIVATE_SENTINEL",
      },
    );
    expect(invalid).not.toHaveProperty("finishReason");
    expect(invalid).not.toHaveProperty("outputTokens");
    expect(invalid).not.toHaveProperty("emptyStepCause");

    for (const kept of [0, 1_000_000]) {
      expect(
        buildStrictLogRow("route.operation.failed", {}, { outputTokens: kept }),
      ).toMatchObject({ outputTokens: kept });
      expect(
        buildLegacyLogRow("[harness] turn failed", { outputTokens: kept }),
      ).toMatchObject({ outputTokens: kept });
    }
    for (const dropped of [-1, 1.5, 1_000_001, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        buildStrictLogRow("route.operation.failed", {}, { outputTokens: dropped }),
      ).not.toHaveProperty("outputTokens");
      expect(
        buildLegacyLogRow("[harness] turn failed", { outputTokens: dropped }),
      ).not.toHaveProperty("outputTokens");
    }
  });
});
