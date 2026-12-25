import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ANALYTICS_CONSENT_COOKIE } from "../../../../../shared/analytics-consent-cookie.js";

// The actor lives for the process, so each test gets a fresh module.
let metrics: typeof import("../runtime-metrics.js");
let app: Hono;
const sent = vi.fn();

const emit = () =>
  metrics.emitLocalRuntimeEvent("local_runtime_install_started", {
    harness_id: "claude-code",
  });
const request = (path: string, consent?: "granted" | "denied") =>
  app.request(path, {
    headers: consent
      ? { cookie: `${ANALYTICS_CONSENT_COOKIE}=${consent}` }
      : {},
  });

beforeEach(async () => {
  vi.resetModules();
  sent.mockClear();
  metrics = await import("../runtime-metrics.js");
  metrics.setRuntimeMetricsSinkForTests((_event, props, distinctId) =>
    sent(distinctId, props),
  );
  const { requestLogContextMiddleware } =
    await import("../../../../middleware/request-log-context.js");
  const { requestAllowsAnalytics } =
    await import("../../../analytics-consent.js");
  app = new Hono();
  app.use("*", requestLogContextMiddleware);
  app.get("/api/setup", (c) => {
    metrics.noteRuntimeMetricsActor("user_1", requestAllowsAnalytics(c));
    return c.text("ok");
  });
  app.get("/api/other", (c) => c.text("ok"));
});

afterEach(() => metrics.setRuntimeMetricsSinkForTests(null));

it("sends nothing for a person who declined or has not answered", async () => {
  await request("/api/setup", "denied");
  emit();
  await request("/api/setup");
  emit();
  expect(sent).not.toHaveBeenCalled();
});

it("sends for a person who allowed analytics, until any request carries a refusal", async () => {
  await request("/api/setup", "granted");
  emit();
  expect(sent).toHaveBeenCalledExactlyOnceWith("user_1", {
    harness_id: "claude-code",
  });
  await request("/api/other", "denied");
  emit();
  expect(sent).toHaveBeenCalledOnce();
});

it("keeps the same person's answer for background work, and nobody else's", async () => {
  await request("/api/setup", "granted");
  metrics.noteRuntimeMetricsActor("user_1");
  emit();
  expect(sent).toHaveBeenCalledOnce();
  metrics.noteRuntimeMetricsActor("user_2");
  emit();
  expect(sent).toHaveBeenCalledOnce();
});
