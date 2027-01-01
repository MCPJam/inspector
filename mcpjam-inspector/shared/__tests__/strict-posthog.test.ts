import { describe, expect, it } from "vitest";
import {
  rebuildStrictPostHogEvent,
  telemetryRouteTemplate,
} from "../strict-posthog";
import { applyEventPolicy } from "../../server/routes/relay-privacy";
import { relayPromptId } from "../../server/routes/relay-event-metadata";
import {
  CONSERVATIVE_TELEMETRY_POLICY,
  FULL_TELEMETRY_POLICY,
} from "../telemetry-privacy";

const secret = "customer.example/PROJECT_SENTINEL?token=TOKEN_SENTINEL";
const product = {
  event: "send_message",
  timestamp: secret,
  $set: { name: secret },
  properties: {
    location: "chat_tab",
    multi_model_count: 2,
    multi_model_enabled: true,
    distinct_id: secret,
    model_name: secret,
    custom: { [secret]: secret },
    $exception_list: [{ value: secret }],
    $current_url: secret,
    $device_id: secret,
    $session_id: secret,
    $set: { name: secret },
    $ip: secret,
  },
};

describe("strict PostHog reconstruction", () => {
  it.each(["not_now", "superseded"])("joins Auto OAuth %s events across policies without forwarding caller data", (decisionValue) => {
    const promptId = "00112233445566778899aabbccddeeff";
    const properties = {
      location: "auto_oauth_authorization_dialog",
      prompt_id: promptId,
      server_name: secret,
      server_url: secret,
    };
    const shown = {
      ...product,
      event: "server_auto_oauth_prompt_shown",
      properties,
    };
    const resolved = {
      ...product,
      event: "server_auto_oauth_prompt_resolved",
      properties: { ...properties, decision: decisionValue },
    };
    const impression = applyEventPolicy(
      shown,
      CONSERVATIVE_TELEMETRY_POLICY,
      null,
    );
    const decision = applyEventPolicy(resolved, FULL_TELEMETRY_POLICY, null);
    const forwardedId = relayPromptId(promptId);

    expect(forwardedId).toMatch(/^[0-9a-f]{32}$/);
    expect(forwardedId).not.toBe(promptId);
    expect(impression).toMatchObject({
      event: shown.event,
      properties: { location: properties.location, prompt_id: forwardedId },
    });
    expect(decision).toMatchObject({
      event: resolved.event,
      properties: { prompt_id: forwardedId, decision: decisionValue },
    });
    expect(JSON.stringify([impression, decision])).not.toContain("SENTINEL");
    expect(
      applyEventPolicy(
        { ...shown, properties: { ...properties, prompt_id: secret } },
        CONSERVATIVE_TELEMETRY_POLICY,
        null,
      ),
    ).toBeNull();
    expect(
      applyEventPolicy(
        { ...resolved, properties: { ...properties, decision: secret } },
        FULL_TELEMETRY_POLICY,
        null,
      ),
    ).toBeNull();
  });

  it.each([CONSERVATIVE_TELEMETRY_POLICY, FULL_TELEMETRY_POLICY])(
    "forwards only the allowed webhook receiver fields under $content policy",
    (policy) => {
      const event = {
        ...product,
        event: "local_webhook_receiver_failed",
        properties: {
          ...product.properties,
          receiver_kind: "custom",
          failure_category: "callback_tls_error",
          callback_url: secret,
          server_id: secret,
        },
      };
      const result = applyEventPolicy(event, policy, null);
      expect(result).toEqual({
        event: "local_webhook_receiver_failed",
        timestamp: expect.any(String),
        uuid: expect.any(String),
        properties: {
          token: expect.stringMatching(/^phc_/),
          app_version: expect.any(String),
          distinct_id: "strict",
          $process_person_profile: false,
          $geoip_disable: true,
          receiver_kind: "custom",
          failure_category: "callback_tls_error",
        },
      });
      expect(
        applyEventPolicy({
          ...event,
          properties: { ...event.properties, failure_category: secret },
        }, policy, null),
      ).toBeNull();
      expect(
        applyEventPolicy({
          ...event,
          event: "local_webhook_receiver_selected",
        }, policy, null),
      ).toMatchObject({
        event: "local_webhook_receiver_selected",
        properties: { receiver_kind: "custom" },
      });
    },
  );

  it.each(["hosted", "self_hosted"])("retains closed launch-health outcomes through the strict relay for %s", (deployment) => {
    const event = {
      ...product,
      event: "extension_launch_completed",
      properties: {
        ...product.properties,
        location: "host_workspace",
        launch_kind: "settings",
        host_profile: "codex",
        outcome: "failure",
        failure_stage: "execution",
        deployment,
        environment: "staging",
        source: "client",
        operationId: secret,
        serverId: secret,
        error: secret,
      },
    };
    const result = applyEventPolicy(event, CONSERVATIVE_TELEMETRY_POLICY, null);
    expect(result).toEqual({
      event: "extension_launch_completed",
      timestamp: expect.any(String),
      uuid: expect.any(String),
      properties: {
        token: expect.stringMatching(/^phc_/),
        app_version: expect.stringMatching(/^\d+\.\d+\.\d+/),
        distinct_id: "strict",
        $process_person_profile: false,
        $geoip_disable: true,
        location: "host_workspace",
        launch_kind: "settings",
        host_profile: "codex",
        outcome: "failure",
        failure_stage: "execution",
        deployment,
        environment: "staging",
        source: "client",
      },
    });
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
  });

  it("rejects free-form, unknown or missing launch-health values", () => {
    const result = rebuildStrictPostHogEvent({
      event: "extension_launch_completed",
      properties: {
        location: secret, launch_kind: "invented", host_profile: secret,
        outcome: "invented", failure_stage: secret, deployment: secret,
        source: "server", error: secret,
      },
    });
    expect(result).toBeNull();
    expect(rebuildStrictPostHogEvent({
      event: "extension_launch_completed",
      properties: { location: "host_workspace", deployment: "hosted" },
    })).toBeNull();
  });

  it("retains an approved product signal and drops unknown envelope and SDK fields", () => {
    const result = rebuildStrictPostHogEvent(product);
    expect(result).toEqual({
      event: "send_message",
      properties: {
        token: expect.stringMatching(/^phc_/),
        app_version: expect.stringMatching(/^\d+\.\d+\.\d+/),
        distinct_id: "strict",
        $process_person_profile: false,
        $geoip_disable: true,
        location: "chat_tab",
        multi_model_count: 2,
        multi_model_enabled: true,
      },
    });
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
    expect(product.properties.model_name).toBe(secret);
  });

  it.each([
    "$snapshot",
    "$exception",
    "$autocapture",
    "$rageclick",
    "$survey_sent",
    "$identify",
    "$groupidentify",
    "unknown",
    "toString",
  ])("drops %s", (event) => {
    expect(rebuildStrictPostHogEvent({ ...product, event })).toBeNull();
  });

  it.each([
    "conformance_tab",
    "score_runner",
    "compat_page",
    "compat_detail_modal",
  ])("keeps a conformance run started from %s", (location) => {
    const result = rebuildStrictPostHogEvent({
      event: "conformance_run_triggered",
      properties: {
        location,
        run_source: "ui",
        source: "client",
        server_url: secret,
      },
    });
    expect(result?.properties).toMatchObject({ location, run_source: "ui" });
    expect(result?.properties).not.toHaveProperty("source");
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
  });

  it("drops a conformance run_source or location the app never sends", () => {
    const result = rebuildStrictPostHogEvent({
      event: "conformance_run_triggered",
      properties: { location: "chat_tab", run_source: "cli" },
    });
    expect(result?.event).toBe("conformance_run_triggered");
    expect(result?.properties).not.toHaveProperty("location");
    expect(result?.properties).not.toHaveProperty("run_source");
  });

  it.each([NaN, Infinity, -1, 1.5, 1_000_001, secret])(
    "drops invalid numeric measurements %s",
    (multi_model_count) => {
      const result = rebuildStrictPostHogEvent({
        event: "send_message",
        properties: { multi_model_count, location: secret },
      });
      expect(result?.properties).not.toHaveProperty("multi_model_count");
      expect(result?.properties).not.toHaveProperty("location");
    },
  );

  it("templates routes while dropping hosts, titles and referrers", () => {
    expect(telemetryRouteTemplate(`https://${secret}`)).toBe("/:path");
    const result = rebuildStrictPostHogEvent({
      event: "$pageview",
      properties: {
        $current_url: `https://customer.example/projects/${secret}`,
        $referrer: secret,
        $title: secret,
      },
    });
    expect(result?.properties).toMatchObject({
      $pathname: "/projects/:projectId",
    });
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
  });

  it("applies strict reconstruction regardless of a permissive replay field, retaining full behavior only for full policy", () => {
    expect(
      applyEventPolicy(
        product,
        { ...CONSERVATIVE_TELEMETRY_POLICY, recording: "full" },
        "full",
      ),
    ).toMatchObject(rebuildStrictPostHogEvent(product)!);
    expect(
      applyEventPolicy(product, FULL_TELEMETRY_POLICY, "full"),
    ).toMatchObject({ timestamp: secret, properties: { model_name: secret } });
    expect(
      applyEventPolicy(
        { event: "$snapshot" },
        CONSERVATIVE_TELEMETRY_POLICY,
        "full",
      ),
    ).toBeNull();
  });
});

describe("strict startup events", () => {
  it.each(["app_startup_blocked", "app_startup_recovered"])(
    "keeps only closed fields for %s",
    (event) => {
      const result = rebuildStrictPostHogEvent({
        event,
        properties: {
          location: "app",
          platform: "win",
          deployment: "self_hosted",
          stage: "app_load/session_refresh_failed",
          trigger: "failure",
          elapsed_ms: 21_400,
          user_agent: secret,
        },
      });
      expect(result).toEqual({
        event,
        properties: expect.objectContaining({
          distinct_id: "strict",
          $process_person_profile: false,
          location: "app",
          platform: "win",
          deployment: "self_hosted",
          stage: "app_load/session_refresh_failed",
          trigger: "failure",
          elapsed_ms: 21_400,
        }),
      });
      expect(JSON.stringify(result)).not.toContain("SENTINEL");
    },
  );

  it("drops a stage or trigger outside the catalog", () => {
    const result = rebuildStrictPostHogEvent({
      event: "app_startup_blocked",
      properties: { stage: secret, trigger: secret, elapsed_ms: -1 },
    });
    expect(result?.properties).not.toHaveProperty("stage");
    expect(result?.properties).not.toHaveProperty("trigger");
    expect(result?.properties).not.toHaveProperty("elapsed_ms");
  });

  it("forwards app_startup_started", () => {
    const result = rebuildStrictPostHogEvent({
      event: "app_startup_started",
      properties: { location: "app", platform: "web", deployment: "hosted" },
    });
    expect(result?.properties).toMatchObject({
      platform: "web",
      deployment: "hosted",
    });
  });
});

describe("strict app launches", () => {
  const launch = {
    ...product,
    event: "app_launched",
    properties: {
      ...product.properties,
      location: "app",
      is_authenticated: true,
      platform: "web",
      deployment: "hosted",
      launch_trigger: "timeout",
      policy_wait_ms: 10_000,
      user_agent: secret,
      version: secret,
    },
  };

  it("counts a launch captured before the content grant, with closed fields only", () => {
    const result = applyEventPolicy(launch, CONSERVATIVE_TELEMETRY_POLICY, null);
    expect(result).toEqual({
      event: "app_launched",
      timestamp: expect.any(String),
      uuid: expect.any(String),
      properties: {
        token: expect.stringMatching(/^phc_/),
        app_version: expect.stringMatching(/^\d+\.\d+\.\d+/),
        distinct_id: "strict",
        $process_person_profile: false,
        $geoip_disable: true,
        location: "app",
        is_authenticated: true,
        platform: "web",
        deployment: "hosted",
        launch_trigger: "timeout",
        policy_wait_ms: 10_000,
      },
    });
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
  });

  it("attributes a signed-in strict launch to the relay's actor id", () => {
    const result = rebuildStrictPostHogEvent(launch, "user_01ACTOR");
    expect(result).toMatchObject({ properties: { distinct_id: "user_01ACTOR" } });
  });

  it("drops launch values outside the catalog", () => {
    const result = rebuildStrictPostHogEvent({
      event: "app_launched",
      properties: {
        location: secret,
        is_authenticated: "true",
        platform: secret,
        deployment: secret,
        launch_trigger: secret,
        policy_wait_ms: 1.5,
      },
    });
    expect(result?.properties).not.toHaveProperty("location");
    expect(result?.properties).not.toHaveProperty("is_authenticated");
    expect(result?.properties).not.toHaveProperty("platform");
    expect(result?.properties).not.toHaveProperty("deployment");
    expect(result?.properties).not.toHaveProperty("launch_trigger");
    expect(result?.properties).not.toHaveProperty("policy_wait_ms");
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
  });
});

describe("strict sign-in attempts", () => {
  it("counts a failed attempt with closed fields only and no organization group", () => {
    const result = rebuildStrictPostHogEvent({
      event: "signin_failed",
      properties: {
        location: "app",
        intent: "sign_in",
        signin_platform: "desktop",
        reason: "insecure_origin",
        platform: "mac",
        $groups: { organization: secret },
        error: secret,
      },
    });
    expect(result?.properties).toMatchObject({
      distinct_id: "strict",
      location: "app",
      intent: "sign_in",
      signin_platform: "desktop",
      reason: "insecure_origin",
    });
    expect(result?.properties).not.toHaveProperty("$groups");
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
  });

  it.each(["signin_started", "signin_completed"])(
    "keeps %s and drops values outside the catalog",
    (event) => {
      const result = rebuildStrictPostHogEvent({
        event,
        properties: {
          location: "promo_redemption",
          intent: "sign_up",
          signin_platform: secret,
          reason: "abandoned",
        },
      });
      expect(result?.properties).toMatchObject({
        location: "promo_redemption",
        intent: "sign_up",
      });
      expect(result?.properties).not.toHaveProperty("signin_platform");
      expect(result?.properties).not.toHaveProperty("reason");
    },
  );
});

describe("strict billing errors", () => {
  it("keeps a refusal's closed fields and drops the organization and the tab", () => {
    const shown = rebuildStrictPostHogEvent({
      event: "billing_error_shown",
      properties: {
        error_code: "credits_exhausted",
        backend_code: "user_rate_limit",
        limit_kind: "credits",
        surface: "web",
        activity: "host-compare",
        display: "dialog",
        plan: "free",
        role: "member",
        $groups: { organization: secret },
      },
    });
    expect(shown?.properties).toMatchObject({
      error_code: "credits_exhausted",
      backend_code: "user_rate_limit",
      limit_kind: "credits",
      surface: "web",
      display: "dialog",
      plan: "free",
      role: "member",
    });
    expect(shown?.properties).not.toHaveProperty("activity");
    expect(JSON.stringify(shown)).not.toContain("SENTINEL");

    const action = rebuildStrictPostHogEvent({
      event: "billing_error_action",
      properties: { error_code: "credits_exhausted", action: "dismissed", activity: "chat" },
    });
    expect(action?.properties).toMatchObject({ action: "dismissed", activity: "chat" });
  });
});

it("keeps only bounded App admission failure fields", () => {
  const properties = { reason: "receipt_expired", phase: "open", status: 400 };
  const event = "app_admission_failed";
  const row = rebuildStrictPostHogEvent({ event, properties: { ...properties, message: secret } });
  expect(row?.properties).toMatchObject(properties);
  expect(JSON.stringify(row)).not.toContain(secret);
  expect(rebuildStrictPostHogEvent({ event, properties: { ...properties, reason: secret } })?.properties)
    .not.toHaveProperty("reason");
});
