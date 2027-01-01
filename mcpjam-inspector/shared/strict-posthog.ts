import {
  CONNECT_ERROR_SLUGS,
  CONNECT_ERROR_TYPES,
  CONNECT_FAILURE_ORIGINS,
  CONNECT_FAILURE_STEPS,
  CONNECT_OUTCOMES,
  SIGN_IN_REASONS,
  httpStatus,
} from "./connect-failure";
import type { ClientAnalyticsEventName } from "./analytics-events";
import { admissionReasons } from "./admission-reasons";
import { version } from "../package.json";
import { POSTHOG_PROJECT_KEY, STRICT_COUNT_MAX } from "./posthog-project";
import { APP_LOAD_STALL_CODES } from "./app-load-stall";
import {
  EXTENSION_OPERATION_ERROR_CODES,
  EXTENSION_OPERATION_PROPERTIES,
} from "./extension-operation-event";

import {
  LOCAL_WEBHOOK_FAILURE_CATEGORIES,
  LOCAL_WEBHOOK_RECEIVER_KINDS,
} from "./local-webhook-telemetry";
import {
  BILLING_BACKEND_CODES,
  BILLING_ERROR_ACTIONS,
  BILLING_ERROR_ACTIVITIES,
  BILLING_ERROR_CODES,
  BILLING_ERROR_DISPLAYS,
  BILLING_ERROR_PLANS,
  BILLING_ERROR_ROLES,
  BILLING_LIMIT_KINDS,
} from "./billing-error-event";

/** A closed catalog, not a sanitizer: unlisted events and properties do not leave. */
type Rule = readonly string[] | "count" | "boolean" | "http_status";
const PLATFORMS = ["web", "npm", "docker", "mac", "win", "electron"] as const;
const TOOL_REQUEST_LOCATIONS = ["tools_tab", "ui_playground"] as const;
const PLAYGROUND_INVOCATIONS = ["manual", "command", "auth_replay"] as const;
export type PlaygroundInvocation = (typeof PLAYGROUND_INVOCATIONS)[number];
const CHAT_REQUEST_LOCATIONS = ["chat_tab", "ui_playground"] as const;
export type ChatRequestLocation = (typeof CHAT_REQUEST_LOCATIONS)[number];
const SIGN_IN_ATTEMPT = {
  location: ["app", "session-refresh", "promo_redemption"],
  intent: ["sign_in", "sign_up"],
  signin_platform: ["web", "desktop", "npx"],
} as const satisfies Record<string, Rule>;
const GITHUB_STAR_PROMPT = {
  location: ["header"],
  trigger: ["conformance", "oauth", "xaa"],
  reason: ["completed", "return_visit"],
  has_advice: "boolean",
} as const satisfies Record<string, Rule>;
const AUTO_OAUTH_PROMPT = {
  location: ["auto_oauth_authorization_dialog"],
} as const satisfies Record<string, Rule>;

const STARTUP_BLOCK_FIELDS = {
  location: ["app"],
  platform: PLATFORMS,
  deployment: ["hosted", "self_hosted"],
  stage: APP_LOAD_STALL_CODES,
  trigger: ["failure", "deadline"],
  guest_failure: ["manual", "transient"],
  elapsed_ms: "count",
} as const satisfies Record<string, Rule>;

// A new client outcome needs a strict schema or desktop counts silently vanish.
type OutcomeEvent = Extract<ClientAnalyticsEventName, `${string}_outcome`>;
type EventRules = Readonly<Record<string, Rule>>;
const CATALOG: Readonly<
  Record<string, EventRules> & Record<OutcomeEvent, EventRules>
> = {
  tunnel_lifecycle: {
    tunnel_surface: ["ui"],
    environment: EXTENSION_OPERATION_PROPERTIES.environment,
    outcome: [
      "started",
      "ready",
      "failed",
      "reused",
      "cancelled",
      "disconnected",
    ],
    tunnel_stage: ["authorization", "request", "grant", "relay"],
    failure_code: ["timeout", "failed"],
  },
  app_admission_recovery: {
    outcome: ["attempt", "approved", "denied", "timeout", "retry", "unavailable"],
  },
  app_admission_failed: {
    phase: ["open", "renew", "recover"],
    status: "count",
    reason: admissionReasons,
  },
  extension_launch_completed: {
    location: ["host_workspace"],
    launch_kind: ["thread", "global", "file", "quick-action", "settings"],
    host_profile: ["chatgpt", "codex"],
    outcome: ["success", "failure"],
    failure_stage: ["none", "execution", "rendering", "timeout", "unknown"],
    deployment: ["hosted", "self_hosted"],
    environment: EXTENSION_OPERATION_PROPERTIES.environment,
    source: ["client"],
  },
  extension_operation_completed: {
    ...EXTENSION_OPERATION_PROPERTIES,
    error_code: EXTENSION_OPERATION_ERROR_CODES,
  },
  // Sent at startup, often before the content grant arrives, so most launches
  // reach the relay as strict. Without this entry every one of them is dropped.
  app_launched: {
    location: ["app"],
    is_authenticated: "boolean",
    platform: PLATFORMS,
    deployment: ["hosted", "self_hosted"],
    // Measures how long the content grant takes, to tune the launch timeout.
    launch_trigger: ["immediate", "grant", "timeout", "hidden"],
    policy_wait_ms: "count",
  },
  // `app_launched` fires only once an actor is known, so a launch that never
  // finishes starting is invisible to it. These two are sent before any actor
  // exists: one per page load, and one when the recovery card appears.
  app_startup_started: {
    location: ["app"],
    platform: PLATFORMS,
    deployment: ["hosted", "self_hosted"],
  },
  app_startup_ready: {
    location: ["app"],
    platform: PLATFORMS,
    deployment: ["hosted", "self_hosted"],
    elapsed_ms: "count",
  },
  // Completions and callback failures are sent on the load that returns from
  // WorkOS, for an actor whose content grant has not arrived yet.
  signin_started: SIGN_IN_ATTEMPT,
  signin_completed: SIGN_IN_ATTEMPT,
  signin_failed: {
    ...SIGN_IN_ATTEMPT,
    reason: [
      "insecure_origin",
      "start_error",
      "callback_error",
      "code_exchange_failed",
      "abandoned",
    ],
  },
  app_startup_blocked: {
    ...STARTUP_BLOCK_FIELDS,
    auth_wait: ["provider_loading", "convex_loading", "unresolved"],
    deadline_at_tracker: ["elapsed", "remaining"],
  },
  app_startup_recovered: STARTUP_BLOCK_FIELDS,
  connecting_server: {
    platform: PLATFORMS,
    location: [
      "active_server_selector",
      "json_import_modal",
      "playground_tools_rail",
      "servers_tab",
    ],
  },
  server_connect_outcome: {
    platform: PLATFORMS,
    outcome: CONNECT_OUTCOMES,
    flow: ["connect", "reconnect", "background"],
    hosted: "boolean",
    transport: ["stdio", "http"],
    duration_ms: "count",
    error_slug: [
      ...CONNECT_ERROR_SLUGS,
      "setup/server_mapping_missing",
      "inspector/http_error",
    ],
    failure_step: CONNECT_FAILURE_STEPS,
    sign_in_reason: SIGN_IN_REASONS,
    failure_origin: CONNECT_FAILURE_ORIGINS,
    error_type: CONNECT_ERROR_TYPES,
    http_status: "http_status",
    inspector_http_status: "http_status",
  },
  chat_request_started: { location: CHAT_REQUEST_LOCATIONS, platform: PLATFORMS },
  tool_request_started: { location: TOOL_REQUEST_LOCATIONS, platform: PLATFORMS },
  chat_request_outcome: {
    location: CHAT_REQUEST_LOCATIONS,
    platform: PLATFORMS,
    outcome: ["finished", "stopped", "failed"],
    reason: ["none", "aborted", "disconnect", "http", "network", "stream"],
    duration_ms: "count",
    http_status: "http_status",
  },
  tool_request_outcome: {
    http_status: "http_status",
    location: TOOL_REQUEST_LOCATIONS,
    platform: PLATFORMS,
    outcome: ["finished", "pending", "failed", "stopped"],
    reason: ["none", "cancelled", "exception", "task", "elicitation", "sign_in", "tool_error", "request_error"],
    duration_ms: "count",
  },
  send_message: {
    location: ["chat_tab", "ui_playground"],
    multi_model_enabled: "boolean",
    multi_model_count: "count",
  },
  edit_message: { location: ["chat_tab", "ui_playground"] },
  execute_tool: {
    location: ["parameters_panel", "tools_sidebar"],
    as_task: "boolean",
  },
  eval_suite_run_started: {
    location: ["ci_evals_tab"],
    num_test_cases: "count",
    num_tests: "count",
    num_models: "count",
    replay: "boolean",
  },
  conformance_run_triggered: {
    location: [
      "conformance_tab",
      "score_runner",
      "compat_page",
      "compat_detail_modal",
    ],
    run_source: ["ui"],
  },
  local_webhook_receiver_selected: {
    receiver_kind: LOCAL_WEBHOOK_RECEIVER_KINDS,
  },
  local_webhook_receiver_failed: {
    receiver_kind: LOCAL_WEBHOOK_RECEIVER_KINDS,
    failure_category: LOCAL_WEBHOOK_FAILURE_CATEGORIES,
  },
  conformance_tab_viewed: { location: ["conformance_tab"] },
  conformance_run_completed: {
    location: ["conformance_tab"],
    run_source: ["ui"],
    outcome: ["passed", "failed", "incomplete"],
    has_advice: "boolean",
    scored: "boolean",
  },
  github_star_prompt_shown: GITHUB_STAR_PROMPT,
  github_star_prompt_clicked: {
    ...GITHUB_STAR_PROMPT,
    cta: ["primary", "star_button"],
  },
  github_star_prompt_dismissed: {
    ...GITHUB_STAR_PROMPT,
    close_reason: ["not_now", "dismiss"],
  },
  github_star_button_clicked: { location: ["header", "settings"] },
  server_auto_oauth_prompt_shown: AUTO_OAUTH_PROMPT,
  server_auto_oauth_prompt_resolved: {
    ...AUTO_OAUTH_PROMPT,
    decision: ["continue", "not_now", "dismiss", "superseded"],
  },
  // Desktop and shared-link sessions are strict; without these entries their
  // billing refusals would be dropped. The organization group never leaves.
  billing_error_shown: {
    error_code: BILLING_ERROR_CODES,
    backend_code: BILLING_BACKEND_CODES,
    limit_kind: BILLING_LIMIT_KINDS,
    surface: ["web"],
    activity: BILLING_ERROR_ACTIVITIES,
    display: BILLING_ERROR_DISPLAYS,
    plan: BILLING_ERROR_PLANS,
    role: BILLING_ERROR_ROLES,
  },
  billing_error_action: {
    error_code: BILLING_ERROR_CODES,
    action: BILLING_ERROR_ACTIONS,
    surface: ["web"],
    activity: BILLING_ERROR_ACTIVITIES,
  },
  $pageview: {},
  host_catalog_degraded: {},
  $pageleave: {},
};

/** Counted signals whose listed properties must all be present and valid. */
const REQUIRED_PROPERTY_EVENTS: ReadonlySet<string> = new Set([
  "chat_request_started",
  "chat_request_outcome",
  "tool_request_started",
  "tool_request_outcome",
  "extension_launch_completed",
  "extension_operation_completed",
  "local_webhook_receiver_selected",
  "local_webhook_receiver_failed",
  "server_auto_oauth_prompt_shown",
  "server_auto_oauth_prompt_resolved",
]);

export function isAutoOAuthPromptEvent(event: unknown): boolean {
  return (
    event === "server_auto_oauth_prompt_shown" ||
    event === "server_auto_oauth_prompt_resolved"
  );
}

export function telemetryRouteTemplate(value: unknown): string {
  if (typeof value !== "string") return "/:path";
  const path = value.replace(/^https?:\/\/[^/]+/, "").split(/[?#]/, 1)[0];
  if (path === "/") return "/";
  if (/^\/projects\/[^/]+(?:\/.*)?$/.test(path)) return "/projects/:projectId";
  return (
    ["/chat", "/evals", "/settings", "/servers", "/organizations"].find(
      (route) => path === route || path.startsWith(`${route}/`),
    ) ?? "/:path"
  );
}

export function rebuildStrictPostHogEvent(
  value: unknown,
  actorId?: string,
  landingHost?: string,
): { event: string; properties: Record<string, unknown> } | null {
  if (typeof value !== "object" || value === null) return null;
  const event = value as Record<string, unknown>;
  if (typeof event.event !== "string" || !Object.hasOwn(CATALOG, event.event))
    return null;
  // The relay supplies the request host independently of the event payload.
  const caniuse = landingHost === "caniuse.dev" || landingHost === "www.caniuse.dev";
  if (event.event === "host_catalog_degraded" && !caniuse) return null;
  const source =
    typeof event.properties === "object" && event.properties !== null
      ? (event.properties as Record<string, unknown>)
      : {};
  // Incomplete events would skew counts in the monitor.
  if (REQUIRED_PROPERTY_EVENTS.has(event.event) &&
      Object.entries(CATALOG[event.event]).some(([key, rule]) => {
        const candidate = source[key];
        return typeof rule !== "string" &&
          (typeof candidate !== "string" || !rule.includes(candidate));
      })) return null;
  const properties: Record<string, unknown> = {
    token: POSTHOG_PROJECT_KEY,
    app_version: version,
    // The relay cannot authenticate a supplied actor id. Keep aggregate counts
    // without treating arbitrary client text as an app-owned identity.
    distinct_id: actorId ?? "strict",
    $process_person_profile: false,
    $geoip_disable: true,
  };
  for (const [key, rule] of Object.entries(CATALOG[event.event])) {
    const candidate = source[key];
    if (rule === "http_status") {
      const status = httpStatus(candidate);
      if (status !== undefined) properties[key] = status;
    } else if (rule === "count") {
      if (
        typeof candidate === "number" &&
        Number.isInteger(candidate) &&
        candidate >= 0 &&
        candidate <= STRICT_COUNT_MAX
      )
        properties[key] = candidate;
    } else if (rule === "boolean") {
      if (typeof candidate === "boolean") properties[key] = candidate;
    } else if (typeof candidate === "string" && rule.includes(candidate)) {
      properties[key] = candidate;
    }
  }
  if (event.event === "tunnel_lifecycle") {
    if (!properties.tunnel_surface || !properties.outcome) return null;
    if (properties.outcome === "failed") {
      if (!properties.tunnel_stage || !properties.failure_code) return null;
    } else {
      delete properties.tunnel_stage;
      delete properties.failure_code;
    }
  }
  // Older and current Tools-tab requests carry only their original location.
  // Playground traffic must identify who dispatched it, on both paired events.
  if (
    (event.event === "tool_request_started" || event.event === "tool_request_outcome") &&
    properties.location === "ui_playground"
  ) {
    const invocation = PLAYGROUND_INVOCATIONS.find((value) => value === source.invocation);
    if (!invocation) return null;
    properties.invocation = invocation;
  }
  if (
    event.event === "app_startup_blocked" &&
    (properties.stage !== "app_load/auth_pending" || properties.trigger !== "deadline")
  ) {
    delete properties.auth_wait;
    delete properties.deadline_at_tracker;
  }
  if (
    properties.stage !== "app_load/guest_session_failed" ||
    properties.trigger !== "failure"
  ) {
    delete properties.guest_failure;
  }
  if (
    properties.failure_step !== "sign_in" ||
    (properties.outcome !== "failure" && properties.outcome !== "timeout")
  ) {
    delete properties.sign_in_reason;
  }
  // Background failures can lack a transport, and only timed attempts have
  // durations. Require just the dimensions that define each count.
  if (event.event === "connecting_server" && !properties.location) return null;
  if (
    event.event === "server_connect_outcome" &&
    (!properties.outcome || !properties.flow)
  )
    return null;
  if (
    caniuse &&
    (event.event === "$pageview" || event.event === "host_catalog_degraded")
  ) {
    properties.$host = landingHost;
  }
  if (event.event === "$pageview" || event.event === "$pageleave") {
    properties.$pathname = telemetryRouteTemplate(
      source.$pathname ?? source.$current_url,
    );
  }
  return { event: event.event, properties };
}
