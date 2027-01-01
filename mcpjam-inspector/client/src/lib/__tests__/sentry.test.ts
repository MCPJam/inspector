import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const init = vi.fn();
const replayIntegration = vi.fn(() => ({ name: "Replay" }));
const browserTracingIntegration = vi.fn(() => ({ name: "BrowserTracing" }));
const getClient = vi.fn();
const addIntegration = vi.fn();
const captureException = vi.fn();
const captureMessage = vi.fn();
const addEventProcessor = vi.fn();
const withScope = vi.fn((callback: (scope: unknown) => void) => callback({ addEventProcessor }));

vi.mock("@sentry/react", () => ({
  init,
  replayIntegration,
  browserTracingIntegration,
  getClient,
  addIntegration,
  captureException,
  captureMessage,
  withScope,
}));

/** Stand in for the Replay integration instance the client hands back. */
function stubReplay(recording: boolean) {
  const replay = {
    start: vi.fn(),
    stop: vi.fn(),
    getReplayId: vi.fn(() => (recording ? "replay-id" : undefined)),
  };
  getClient.mockReturnValue({ getIntegrationByName: () => replay });
  return replay;
}

async function allowFullContext() {
  const telemetry = await import("../telemetry-context");
  telemetry.setTelemetryActor("user_01K00000000000000000000000");
  telemetry.setTelemetryCaptureContext({
    projectIds: ["project_test"],
    organizationIds: [],
  });
  telemetry.setTelemetryContentPolicy("user_01K00000000000000000000000", "full");
  (await import("../session-privacy")).setSessionPrivacy("full");
}

describe("client sentry init", () => {
  beforeEach(() => {
    vi.stubGlobal("__APP_VERSION__", "2.34.0-test");
    vi.stubGlobal("__BUILD_SURFACE__", "npm");
    init.mockClear();
    replayIntegration.mockClear();
    browserTracingIntegration.mockClear();
    getClient.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("tags self_hosted and stamps the bundle version as the release", async () => {
    const { resolveClientSentryConfig } = await import("../sentry");
    const config = resolveClientSentryConfig();

    expect(config.release).toBe("2.34.0-test");
    expect(config.initialScope).toEqual({
      tags: { deployment: "self_hosted" },
    });
    expect(config.sendDefaultPii).toBe(false);
  });

  it("initializes desktop identity without dropping deployment tags", async () => {
    vi.stubEnv("PROD", true);
    vi.resetModules();
    const installationId = "installation:12345678-1234-4321-8123-123456789abc";
    vi.stubGlobal("window", {
      location: { origin: "http://localhost:6274", pathname: "/" },
      isElectron: true,
      electronAPI: { sentry: { installationId } },
    });
    const { initSentry } = await import("../sentry");
    initSentry();
    expect(init.mock.calls[0][0].replaysSessionSampleRate).toBe(0);
    expect(init.mock.calls[0][0].replaysOnErrorSampleRate).toBe(0);
    expect(replayIntegration).not.toHaveBeenCalled();
    expect(init.mock.calls[0][0].initialScope).toEqual({
      user: { id: installationId },
      tags: { deployment: "self_hosted", actor_kind: "installation" },
    });
  });
  it("reports the build surface as dist so artifacts resolve per build", async () => {
    const { resolveClientSentryConfig } = await import("../sentry");

    expect(resolveClientSentryConfig().dist).toBe("npm");
  });

  it("reports by default", async () => {
    const { resolveClientSentryConfig } = await import("../sentry");

    expect(resolveClientSentryConfig().enabled).toBe(true);
  });

  it("stops reporting when the bundle is built with VITE_DISABLE_SENTRY", async () => {
    vi.stubEnv("VITE_DISABLE_SENTRY", "true");
    vi.resetModules();
    const { resolveClientSentryConfig } = await import("../sentry");

    expect(resolveClientSentryConfig().enabled).toBe(false);
  });

  it("stops reporting when the server says DO_NOT_TRACK, with no rebuild", async () => {
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    vi.stubEnv("PROD", true);
    vi.resetModules();
    window.__MCP_RUNTIME_CONFIG__ = { doNotTrack: true };
    try {
      const { initSentry, resolveClientSentryConfig } = await import("../sentry");

      expect(resolveClientSentryConfig().enabled).toBe(false);
      initSentry();
      expect(init.mock.calls[0][0].enabled).toBe(false);
      expect(init.mock.calls[0][0].replaysSessionSampleRate).toBe(0);
      expect(init.mock.calls[0][0].replaysOnErrorSampleRate).toBe(0);
      expect(replayIntegration).not.toHaveBeenCalled();
    } finally {
      delete window.__MCP_RUNTIME_CONFIG__;
    }
  });

  it("tags hosted when the bundle is built for hosted mode", async () => {
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    vi.resetModules();
    const { resolveClientSentryConfig } = await import("../sentry");

    expect(resolveClientSentryConfig().initialScope.tags.deployment).toBe(
      "hosted",
    );
  });

  it("derives environment from the Vite build mode, not NODE_ENV", async () => {
    vi.stubEnv("VITE_ENVIRONMENT", undefined);
    const { resolveClientSentryConfig } = await import("../sentry");
    expect(import.meta.env.PROD).toBe(false);
    expect(resolveClientSentryConfig().environment).toBe("dev");
  });

  it("reports an optimized preview build as preview, like its rebuilt events", async () => {
    vi.stubEnv("VITE_ENVIRONMENT", "preview");
    vi.stubEnv("PROD", true);
    const { resolveClientSentryConfig } = await import("../sentry");
    expect(resolveClientSentryConfig().environment).toBe("preview");
  });

  it("does not record replays on a self-hosted web build", async () => {
    const { initSentry, resolveClientSentryConfig } = await import("../sentry");

    expect(resolveClientSentryConfig().replaysSessionSampleRate).toBe(0);
    expect(resolveClientSentryConfig().replaysOnErrorSampleRate).toBe(0);

    initSentry();
    const config = init.mock.calls[0][0];
    expect(replayIntegration).not.toHaveBeenCalled();
    expect(browserTracingIntegration).toHaveBeenCalled();
    expect(config.integrations).toHaveLength(1);
  });

  it("samples every eligible hosted session without starting the recorder before permission", async () => {
    // Constructing it here and stopping it later would not do:
    // `replay.stop()` FLUSHES the buffered segment, which is exactly what a
    // `pending` session or a `/results/<token>` page must keep out.
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    vi.stubEnv("VITE_DISABLE_POSTHOG_LOCAL", "false");
    vi.resetModules();
    const { initSentry } = await import("../sentry");

    initSentry();
    const config = init.mock.calls[0][0];
    expect(config.replaysSessionSampleRate).toBe(1);
    expect(config.replaysOnErrorSampleRate).toBe(1.0);
    expect(replayIntegration).not.toHaveBeenCalled();
    expect(config.integrations).toHaveLength(1);
  });

});

describe("syncSentryReplay", () => {
  beforeEach(() => {
    vi.stubGlobal("__APP_VERSION__", "2.34.0-test");
    vi.stubGlobal("__BUILD_SURFACE__", "npm");
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    vi.stubEnv("VITE_DISABLE_POSTHOG_LOCAL", "false");
    getClient.mockReset();
    addIntegration.mockReset();
    replayIntegration.mockClear();
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  /** `../sentry` with the session already at `level`. */
  async function loadAt(
    level: import("../session-privacy").SessionPrivacy | null,
  ) {
    const privacy = await import("../session-privacy");
    await allowFullContext();
    privacy.setSessionPrivacy(level ?? (privacy.recordingSurface() === "off" ? "off" : "pending"));
    return { ...(await import("../sentry")), ...privacy };
  }

  describe("constructing the recorder", () => {
    function clientWithoutReplay() {
      getClient.mockReturnValue({ getIntegrationByName: () => undefined });
    }

    it("never while the level is pending", async () => {
      clientWithoutReplay();
      const { syncSentryReplay } = await loadAt(null);

      syncSentryReplay("/servers");
      expect(addIntegration).not.toHaveBeenCalled();
    });

    it("once the level allows it, with the masking options", async () => {
      clientWithoutReplay();
      const { syncSentryReplay, SENTRY_REPLAY_OPTIONS } = await loadAt("full");

      syncSentryReplay("/servers");
      syncSentryReplay("/tools");

      expect(replayIntegration).toHaveBeenCalledTimes(1);
      expect(replayIntegration).toHaveBeenCalledWith(SENTRY_REPLAY_OPTIONS);
      expect(addIntegration).toHaveBeenCalledTimes(1);
    });

    it("not on a hard load onto /results/, only after leaving it", async () => {
      clientWithoutReplay();
      const { syncSentryReplay } = await loadAt("full");

      syncSentryReplay("/results/secret-token");
      expect(addIntegration).not.toHaveBeenCalled();

      syncSentryReplay("/servers");
      expect(addIntegration).toHaveBeenCalledTimes(1);
    });

    it("never on an off surface", async () => {
      vi.stubEnv("VITE_DISABLE_POSTHOG_LOCAL", "true");
      vi.resetModules();
      clientWithoutReplay();
      const { syncSentryReplay, currentSessionPrivacy } = await loadAt(null);

      expect(currentSessionPrivacy()).toBe("off");
      syncSentryReplay("/servers");
      expect(addIntegration).not.toHaveBeenCalled();
    });
  });

  it("stops an active replay on the way into /results/ and resumes it on the way out", async () => {
    const { syncSentryReplay } = await loadAt("full");
    const replay = stubReplay(true);

    syncSentryReplay("/results/secret-token");
    expect(replay.stop).toHaveBeenCalledTimes(1);
    expect(replay.start).not.toHaveBeenCalled();

    syncSentryReplay("/servers");
    expect(replay.start).toHaveBeenCalledTimes(1);
  });

  it("keeps the resume armed across /results/ → /results/ navigation", async () => {
    // `stop()` clears the replay id, so re-reading it on the second
    // credential path would disarm the resume and the eventual exit would
    // never restart the recording.
    const { syncSentryReplay } = await loadAt("full");
    const replay = stubReplay(true);
    replay.stop.mockImplementation(() =>
      replay.getReplayId.mockReturnValue(undefined),
    );

    syncSentryReplay("/results/token-a");
    syncSentryReplay("/results/token-b");
    syncSentryReplay("/servers");

    expect(replay.stop).toHaveBeenCalledTimes(2);
    expect(replay.start).toHaveBeenCalledTimes(1);
  });

  it("does not resume a replay that was never running", async () => {
    // `start()` bypasses `replaysSessionSampleRate`, so resuming what this
    // guard did not stop would record 100% of the sessions that ever touched
    // a results link.
    const { syncSentryReplay } = await loadAt("full");
    const replay = stubReplay(false);

    syncSentryReplay("/results/secret-token");
    syncSentryReplay("/servers");

    expect(replay.stop).toHaveBeenCalledTimes(1);
    expect(replay.start).not.toHaveBeenCalled();
  });

  it("never starts a replay on an ordinary navigation", async () => {
    const { syncSentryReplay } = await loadAt("full");
    const replay = stubReplay(true);

    syncSentryReplay("/servers");
    syncSentryReplay("/tools");

    expect(replay.start).not.toHaveBeenCalled();
    expect(replay.stop).not.toHaveBeenCalled();
  });

  it("stops at masked and starts a new replay only when full returns", async () => {
    const { syncSentryReplay, setSessionPrivacy } = await loadAt("full");
    const replay = stubReplay(true);

    syncSentryReplay("/servers");
    setSessionPrivacy("masked");
    syncSentryReplay("/servers");
    setSessionPrivacy("full");
    syncSentryReplay("/servers");

    expect(replay.stop).toHaveBeenCalledOnce();
    expect(replay.start).toHaveBeenCalledOnce();
  });

  it("resumes a buffering replay as a buffering replay", async () => {
    const { syncSentryReplay, setSessionPrivacy } = await loadAt("full");
    const replay = stubReplay(true) as ReturnType<typeof stubReplay> & {
      getRecordingMode: ReturnType<typeof vi.fn>;
      startBuffering: ReturnType<typeof vi.fn>;
    };
    replay.getRecordingMode = vi.fn(() => "buffer");
    replay.startBuffering = vi.fn();
    replay.stop.mockImplementation(() =>
      replay.getReplayId.mockReturnValue(undefined),
    );

    syncSentryReplay("/results/secret-token");
    setSessionPrivacy("full");
    syncSentryReplay("/servers");

    expect(replay.startBuffering).toHaveBeenCalledTimes(1);
    expect(replay.start).not.toHaveBeenCalled();
  });

  it("stops on a location whose query carries a secret", async () => {
    const { syncSentryReplay } = await loadAt("full");
    const replay = stubReplay(true);

    syncSentryReplay({ pathname: "/servers", search: "?code=abc" });
    expect(replay.stop).toHaveBeenCalledTimes(1);
  });

  it("holds the replay stopped while the level drops back to pending", async () => {
    const { syncSentryReplay, setSessionPrivacy } = await loadAt("full");
    const replay = stubReplay(true);
    replay.stop.mockImplementation(() =>
      replay.getReplayId.mockReturnValue(undefined),
    );

    setSessionPrivacy("pending");
    syncSentryReplay("/servers");
    expect(replay.stop).toHaveBeenCalledTimes(1);

    setSessionPrivacy("masked");
    syncSentryReplay("/servers");
    expect(replay.start).not.toHaveBeenCalled();
    setSessionPrivacy("full");
    syncSentryReplay("/servers");
    expect(replay.start).toHaveBeenCalledTimes(1);
  });

  describe("analytics consent", () => {
    afterEach(() => {
      window.localStorage.clear();
    });

    it("never constructs the recorder before a visitor who needs consent allows it", async () => {
      window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ = true;
      getClient.mockReturnValue({ getIntegrationByName: () => undefined });
      const { syncSentryReplay } = await loadAt("full");

      syncSentryReplay("/servers");
      expect(addIntegration).not.toHaveBeenCalled();
    });

    it("stops a running replay when consent is withdrawn and resumes it on a new grant", async () => {
      window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ = true;
      window.localStorage.setItem("mcpjam-analytics-consent", "granted");
      const { initSentry } = await loadAt("full");
      const { setAnalyticsConsent } = await import("../analytics-consent");
      const replay = stubReplay(true);
      initSentry();
      const posthog = {
        opt_in_capturing: vi.fn(),
        opt_out_capturing: vi.fn(),
        is_capturing: vi.fn(() => false),
        clear_opt_in_out_capturing: vi.fn(),
        set_config: vi.fn(),
      };

      setAnalyticsConsent(posthog, "denied");
      expect(replay.stop).toHaveBeenCalledTimes(1);
      expect(replay.start).not.toHaveBeenCalled();

      setAnalyticsConsent(posthog, "granted");
      expect(replay.start).toHaveBeenCalledTimes(1);
    });
  });

  it("is a no-op on a self-hosted build", async () => {
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "false");
    vi.resetModules();
    const { syncSentryReplay } = await loadAt(null);
    const replay = stubReplay(true);

    syncSentryReplay("/results/secret-token");
    expect(replay.stop).not.toHaveBeenCalled();
  });

  it("survives a missing client or a client without the Replay integration", async () => {
    // Deliberately on the hosted surface: with HOSTED_MODE off the function
    // returns at its first guard and never reaches `getClient()`, so the
    // assertion would pass no matter what the client guard did.
    const { syncSentryReplay } = await loadAt("full");

    getClient.mockReturnValue(undefined);
    expect(() => syncSentryReplay("/results/x")).not.toThrow();
    expect(() => syncSentryReplay("/servers")).not.toThrow();

    getClient.mockReturnValue({ getIntegrationByName: () => undefined });
    addIntegration.mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => syncSentryReplay("/servers")).not.toThrow();

    // posthog-js is not the only ad-block target; a client that throws on
    // lookup must not take the render down either.
    getClient.mockReturnValue({
      getIntegrationByName: () => {
        throw new Error("blocked");
      },
    });
    expect(() => syncSentryReplay("/results/x")).not.toThrow();
  });
});

describe("syncSentryReplay, a quick in-and-out", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("resumes only after the guard's stop has finished flushing", async () => {
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    vi.stubEnv("VITE_DISABLE_POSTHOG_LOCAL", "false");
    vi.resetModules();
    const { syncSentryReplay } = await import("../sentry");
    const { setSessionPrivacy } = await import("../session-privacy");
    await allowFullContext();
    setSessionPrivacy("full");
    let finishStop: () => void = () => {};
    const replay = {
      start: vi.fn(),
      stop: vi.fn(() => new Promise<void>((resolve) => (finishStop = resolve))),
      getReplayId: vi.fn(() => "replay-id"),
    };
    getClient.mockReturnValue({ getIntegrationByName: () => replay });

    syncSentryReplay("/results/tok");
    syncSentryReplay("/servers");
    expect(replay.start).not.toHaveBeenCalled();

    finishStop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(replay.start).toHaveBeenCalledTimes(1);
  });

  it("waits for the first stop when a second stop returns at once", async () => {
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    vi.stubEnv("VITE_DISABLE_POSTHOG_LOCAL", "false");
    vi.resetModules();
    const { syncSentryReplay } = await import("../sentry");
    const { setSessionPrivacy } = await import("../session-privacy");
    await allowFullContext();
    setSessionPrivacy("full");
    const events: string[] = [];
    let finishFirstStop: () => void = () => {};
    let stops = 0;
    const replay = {
      start: vi.fn(() => events.push("start")),
      // Like Sentry's: the first stop flushes for a while; a stop while the
      // replay is already stopping returns a resolved promise.
      stop: vi.fn(() => {
        stops += 1;
        if (stops > 1) return Promise.resolve();
        return new Promise<void>((resolve) => {
          finishFirstStop = () => {
            events.push("first stop settled");
            resolve();
          };
        });
      }),
      getReplayId: vi.fn(() => (stops === 0 ? "replay-id" : undefined)),
    };
    getClient.mockReturnValue({ getIntegrationByName: () => replay });

    syncSentryReplay("/results/a");
    syncSentryReplay("/results/b");
    expect(replay.stop).toHaveBeenCalledTimes(2);
    syncSentryReplay("/servers");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(replay.start).not.toHaveBeenCalled();

    finishFirstStop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual(["first stop settled", "start"]);
  });

  it("stays stopped when the location is blocked again before the flush ends", async () => {
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    vi.stubEnv("VITE_DISABLE_POSTHOG_LOCAL", "false");
    vi.resetModules();
    const { syncSentryReplay } = await import("../sentry");
    const { setSessionPrivacy } = await import("../session-privacy");
    await allowFullContext();
    setSessionPrivacy("full");
    // Every stop issued so far finishes flushing together.
    const flushing: (() => void)[] = [];
    const finishStop = () => flushing.splice(0).forEach((resolve) => resolve());
    const replay = {
      start: vi.fn(),
      stop: vi.fn(() => new Promise<void>((resolve) => flushing.push(resolve))),
      getReplayId: vi.fn(() => "replay-id"),
    };
    getClient.mockReturnValue({ getIntegrationByName: () => replay });

    syncSentryReplay("/results/a");
    syncSentryReplay("/servers");
    syncSentryReplay("/results/b");
    finishStop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(replay.start).not.toHaveBeenCalled();

    // …and still resumes on the way out.
    syncSentryReplay("/servers");
    finishStop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(replay.start).toHaveBeenCalledTimes(1);
  });
});

describe("Sentry Replay waits for analytics consent", () => {
  const CONSENT_KEY = "mcpjam-analytics-consent";
  const posthog = {
    opt_in_capturing: vi.fn(),
    opt_out_capturing: vi.fn(),
    is_capturing: vi.fn(() => false),
    clear_opt_in_out_capturing: vi.fn(),
    set_config: vi.fn(),
  };

  beforeEach(() => {
    vi.stubGlobal("__APP_VERSION__", "2.34.0-test");
    vi.stubGlobal("__BUILD_SURFACE__", "npm");
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    vi.stubEnv("VITE_DISABLE_POSTHOG_LOCAL", "false");
    window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ = true;
    window.localStorage.removeItem(CONSENT_KEY);
    init.mockClear();
    getClient.mockReset();
    addIntegration.mockReset();
    replayIntegration.mockClear();
    captureException.mockClear();
    vi.resetModules();
  });

  afterEach(() => {
    window.localStorage.removeItem(CONSENT_KEY);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  /** An initialized `../sentry` at `full`, with the consent store it reads. */
  async function initAtFull() {
    await allowFullContext();
    const sentry = await import("../sentry");
    sentry.initSentry();
    return {
      ...sentry,
      ...(await import("../analytics-consent")),
      ...(await import("../session-privacy")),
    };
  }

  it("does not construct the recorder after the visitor declines", async () => {
    getClient.mockReturnValue({ getIntegrationByName: () => undefined });
    const { syncSentryReplay, setAnalyticsConsent } = await initAtFull();

    setAnalyticsConsent(posthog, "denied");
    syncSentryReplay("/servers");

    expect(addIntegration).not.toHaveBeenCalled();
  });

  it("constructs it as soon as the visitor allows analytics", async () => {
    getClient.mockReturnValue({ getIntegrationByName: () => undefined });
    const { syncSentryReplay, setAnalyticsConsent, SENTRY_REPLAY_OPTIONS } =
      await initAtFull();
    syncSentryReplay("/servers");

    setAnalyticsConsent(posthog, "granted");

    expect(replayIntegration).toHaveBeenCalledWith(SENTRY_REPLAY_OPTIONS);
    expect(addIntegration).toHaveBeenCalledTimes(1);
  });

  it("keeps a withdrawn replay stopped across a navigation until a new grant", async () => {
    window.localStorage.setItem(CONSENT_KEY, "granted");
    const replay = stubReplay(true);
    replay.stop.mockImplementation(() =>
      replay.getReplayId.mockReturnValue(undefined),
    );
    const { syncSentryReplay, setAnalyticsConsent } = await initAtFull();
    syncSentryReplay("/servers");
    expect(replay.stop).not.toHaveBeenCalled();

    setAnalyticsConsent(posthog, "denied");
    expect(replay.stop).toHaveBeenCalledTimes(1);
    expect(replay.start).not.toHaveBeenCalled();

    syncSentryReplay("/tools");
    expect(replay.start).not.toHaveBeenCalled();

    setAnalyticsConsent(posthog, "granted");
    expect(replay.start).toHaveBeenCalledTimes(1);
  });

  it("reports errors without consent", async () => {
    getClient.mockReturnValue({ getIntegrationByName: () => undefined });
    const { captureSentryException } = await initAtFull();
    const error = new Error("boom");

    captureSentryException(error);

    expect(init).toHaveBeenCalledTimes(1);
    expect(init.mock.calls[0][0].enabled).toBe(true);
    expect(captureException).toHaveBeenCalledWith(error, undefined);
    expect(replayIntegration).not.toHaveBeenCalled();
  });
});

it("removes OAuth callback URLs and breadcrumbs from recovery alerts only", async () => {
  const { captureSentryMessage } = await import("../sentry-message");
  addEventProcessor.mockClear();
  captureSentryMessage("Chat sign-in recovery failed", { tags: { source: "chat_auth_resume" }, extra: { continuationId: "c1" } });
  const filter = addEventProcessor.mock.calls[0][0];
  const cleaned = filter({ request: { url: "https://app.test/oauth/callback?code=SECRET&state=SECRET" }, breadcrumbs: [{ message: "SECRET" }], contexts: { page: { url: "SECRET" } }, extra: { continuationId: "c1" } });
  expect(JSON.stringify(cleaned)).not.toContain("SECRET");
  expect(cleaned.extra.continuationId).toBe("c1");
  addEventProcessor.mockClear();
  captureSentryMessage("Other issue", { tags: { source: "other" } });
  expect(addEventProcessor).not.toHaveBeenCalled();
});
