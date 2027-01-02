import { enableMockTelemetry } from "../../test/support/mock-telemetry.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono, type Context } from "hono";

// HOSTED_MODE is a module-load-time const, so it has to be mocked before
// importing analytics.ts. Kept in its own file so the main analytics tests
// (analytics.test.ts) run with the real (local, self-hosted) config.
vi.mock("../../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config.js")>();
  return { ...actual, HOSTED_MODE: true };
});

const captureMock = vi.fn();
const shutdownMock = vi.fn().mockResolvedValue(undefined);

vi.mock("posthog-node", () => ({
  PostHog: vi.fn(function () {
    return { capture: captureMock, shutdown: shutdownMock };
  }),
}));

import { captureServerEvent, shutdownAnalytics } from "../analytics.js";

enableMockTelemetry();

function fakeContext(overrides: {
  requestLogContext?: Record<string, unknown>;
}): Context {
  // A visitor who allowed analytics; consent cases are in analytics.test.ts.
  const headers = new Headers({ cookie: "mcpjam-analytics-consent=granted" });
  return {
    req: { raw: { headers }, header: (name: string) => headers.get(name) ?? undefined },
    var: { requestLogContext: overrides.requestLogContext },
    get: () => undefined,
  } as unknown as Context;
}

describe("captureServerEvent (hosted mode)", () => {
  beforeEach(() => {
    captureMock.mockClear();
    delete process.env.VITE_DISABLE_POSTHOG_LOCAL;
    delete process.env.DO_NOT_TRACK;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await shutdownAnalytics();
  });

  it("keeps request-level events out of PostHog when a caller opts out", async () => {
    const app = new Hono();
    app.post("/send", (c) => {
      c.set("guestId", "guest_sender");
      captureServerEvent(c, "send_message_server");
      return c.json({ accepted: true });
    });
    const send = (headers: Record<string, string>) =>
      app.request("/send", {
        method: "POST",
        // Where consent is not required, so only the opt-out header decides.
        headers: { "cf-ipcountry": "US", ...headers },
      });
    expect(await (await send({ "Sec-GPC": "1" })).json()).toEqual({ accepted: true });
    expect(captureMock).not.toHaveBeenCalled();
    await send({});
    expect(captureMock).toHaveBeenCalledTimes(1);
  });

  it("stamps deployment: hosted", () => {
    vi.stubEnv("DOCKER_CONTAINER", "true");
    captureServerEvent(
      fakeContext({
        requestLogContext: {
          userExternalId: "user_01H00000000000000000000000",
        },
      }),
      "send_message_server",
    );
    expect(captureMock.mock.calls[0][0].properties.platform).toBe("web");
    expect(captureMock.mock.calls[0][0].properties.deployment).toBe("hosted");
  });
});
