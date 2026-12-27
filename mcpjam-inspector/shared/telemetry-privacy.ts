/**
 * Telemetry privacy, shared by the client that captures and the relay that
 * forwards: the policy shape, the capture-context stamp each event carries,
 * the masking a restricted replay is recorded with (in the browser; the relay
 * only passes or drops replay), and the one URL name scrubber both sides
 * use.
 *
 * The policy comes from the backend (`telemetryPrivacy:getContext`), resolved
 * through the viewer's own project and organization access:
 *
 *   recording  `full` | `masked` | `off`   what session replay may record;
 *                                          `off` is no replay at all
 *   identity   `full` | `id_only`          whether name and email may ride
 *                                          along
 *
 * Anything that cannot be resolved — no answer yet, no access, no
 * authentication, a backend failure — is `CONSERVATIVE_TELEMETRY_POLICY`.
 * Policies combine by taking the stricter value of each field (`off` beats
 * `masked` beats `full`); nothing a client says can make a policy laxer than
 * the backend's.
 */

import { scrubSensitiveUrl } from "./credential-url";
import { scrubCredentialsInText } from "./credential-urls";

export type TelemetryRecording = "full" | "masked" | "off";
export type TelemetryIdentity = "full" | "id_only";
export type TelemetryContent = "full" | "strict";

export interface TelemetryPolicy {
  recording: TelemetryRecording;
  identity: TelemetryIdentity;
  content: TelemetryContent;
}

export const CONSERVATIVE_TELEMETRY_POLICY: Readonly<TelemetryPolicy> =
  Object.freeze({ recording: "off", identity: "id_only", content: "strict" });

export const FULL_TELEMETRY_POLICY: Readonly<TelemetryPolicy> = Object.freeze({
  recording: "full",
  identity: "full",
  content: "full",
});

export function isTelemetryPolicy(value: unknown): value is TelemetryPolicy {
  if (typeof value !== "object" || value === null) return false;
  const { recording, identity, content } = value as Record<string, unknown>;
  return (
    (recording === "full" || recording === "masked" || recording === "off") &&
    (identity === "full" || identity === "id_only") &&
    (content === "full" || content === "strict")
  );
}

const RECORDING_RANK: Record<TelemetryRecording, number> = {
  full: 0,
  masked: 1,
  off: 2,
};

/**
 * The stricter value of each field. A missing or malformed policy counts as
 * the conservative one, so an unknown never relaxes the result — and never
 * relaxes an `off` among the others either.
 */
export function mostRestrictivePolicy(
  ...policies: ReadonlyArray<TelemetryPolicy | null | undefined>
): TelemetryPolicy {
  let recording: TelemetryRecording = "full";
  let identity: TelemetryIdentity = "full";
  let content: TelemetryContent = "full";
  if (policies.length === 0) return { ...CONSERVATIVE_TELEMETRY_POLICY };
  for (const policy of policies) {
    if (!isTelemetryPolicy(policy)) {
      return mostRestrictivePolicy(
        CONSERVATIVE_TELEMETRY_POLICY,
        ...policies.filter(isTelemetryPolicy),
      );
    }
    if (RECORDING_RANK[policy.recording] > RECORDING_RANK[recording]) {
      recording = policy.recording;
    }
    if (policy.identity === "id_only") identity = "id_only";
    if (policy.content === "strict") content = "strict";
  }
  return { recording, identity, content };
}

// ── Capture-context stamp ──────────────────────────────────────────────

/**
 * The event property the client stamps every PostHog event with at capture
 * time: the contexts in view when it was captured and the policy the client
 * applied to it. The relay validates the contexts against the backend and
 * removes the property before anything reaches PostHog.
 *
 * Captured, not sent: posthog-js queues and batches events, so a request can
 * leave after the person has navigated elsewhere. The stamp keeps each event
 * tied to where it was captured, so a later, laxer page never relaxes an
 * earlier event's handling.
 */
export const TELEMETRY_CONTEXT_PROPERTY = "$mcpjam_telemetry_context";

/** Matches the backend's `MAX_TELEMETRY_CONTEXT_IDS`. */
export const MAX_TELEMETRY_CONTEXT_IDS = 8;

const MAX_CONTEXT_ID_LENGTH = 64;

export interface TelemetryCaptureContext {
  projectIds: string[];
  organizationIds: string[];
  /**
   * What the client applied. It can only make the relay stricter: the relay
   * forwards with the stricter of this and the backend's answer.
   */
  policy: TelemetryPolicy;
}

/** The stamp as it travels: short keys, a version. */
export interface TelemetryContextStamp {
  v: 2;
  p: string[];
  o: string[];
  r: TelemetryRecording;
  i: TelemetryIdentity;
  c: TelemetryContent;
}

function cleanIds(ids: ReadonlyArray<string | null | undefined>): string[] {
  return [
    ...new Set(
      ids.filter(
        (id): id is string =>
          typeof id === "string" &&
          id.length > 0 &&
          id.length <= MAX_CONTEXT_ID_LENGTH,
      ),
    ),
  ]
    .sort()
    .slice(0, MAX_TELEMETRY_CONTEXT_IDS);
}

export function encodeCaptureContext(
  context: TelemetryCaptureContext,
): TelemetryContextStamp {
  return {
    v: 2,
    p: cleanIds(context.projectIds),
    o: cleanIds(context.organizationIds),
    r: context.policy.recording,
    i: context.policy.identity,
    c: context.policy.content,
  };
}

/**
 * A stamp read back, or `null` when it is missing or malformed. A null
 * context is handled conservatively by the relay.
 */
export function decodeCaptureContext(
  value: unknown,
): TelemetryCaptureContext | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const stamp = value as Record<string, unknown>;
  if (stamp.v !== 2) return null;
  const policy = { recording: stamp.r, identity: stamp.i, content: stamp.c };
  if (!isTelemetryPolicy(policy)) return null;
  const ids = (raw: unknown): string[] | null => {
    if (!Array.isArray(raw) || raw.length > MAX_TELEMETRY_CONTEXT_IDS) {
      return null;
    }
    if (
      !raw.every(
        (id) =>
          typeof id === "string" &&
          id.length > 0 &&
          id.length <= MAX_CONTEXT_ID_LENGTH,
      )
    ) {
      return null;
    }
    return cleanIds(raw as string[]);
  };
  const projectIds = ids(stamp.p);
  const organizationIds = ids(stamp.o);
  if (!projectIds || !organizationIds) return null;
  return { projectIds, organizationIds, policy };
}

/** A stable key for the ids of a context, for grouping a batch's events. */
export function captureContextKey(
  context: Pick<TelemetryCaptureContext, "projectIds" | "organizationIds">,
): string {
  return `${cleanIds(context.projectIds).join(",")}|${cleanIds(
    context.organizationIds,
  ).join(",")}`;
}

// ── Identity ───────────────────────────────────────────────────────────

/**
 * Person properties that name a human. Never sent while identity is
 * `id_only`; the relay removes them from restricted events.
 */
export const IDENTIFYING_PERSON_PROPERTIES: readonly string[] = [
  "email",
  "name",
  "first_name",
  "last_name",
  "occupation",
  "username",
  "$email",
  "$name",
];

/**
 * Person properties (`$set`, `$set_once`) without the fields that name a
 * human. Anything that is not an object is returned as it is.
 */
export function withoutIdentifyingProperties(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return value;
  }
  const out = { ...(value as Record<string, unknown>) };
  for (const key of IDENTIFYING_PERSON_PROPERTIES) delete out[key];
  return out;
}

/** posthog-js config keys that carry request headers, the relay bearer. */
export const POSTHOG_HEADER_CONFIG_KEYS = ["request_headers", "xhr_headers"];

/**
 * posthog-js records its whole config into a replay as a `$posthog_config`
 * custom event, `request_headers` — the relay bearer — included. Snapshot
 * data with those keys removed; anything that is not an event list is
 * returned as it is.
 */
export function stripPostHogConfigHeaders(snapshotData: unknown): unknown {
  if (!Array.isArray(snapshotData)) return snapshotData;
  return snapshotData.map((entry) => {
    const event = entry as {
      type?: unknown;
      data?: { tag?: unknown; payload?: { config?: unknown } };
    };
    if (
      event?.type !== 5 ||
      event.data?.tag !== "$posthog_config" ||
      typeof event.data.payload?.config !== "object" ||
      event.data.payload.config === null
    ) {
      return entry;
    }
    const config = {
      ...(event.data.payload.config as Record<string, unknown>),
    };
    for (const key of POSTHOG_HEADER_CONFIG_KEYS) delete config[key];
    return {
      ...event,
      data: { ...event.data, payload: { ...event.data.payload, config } },
    };
  });
}

// ── What a masked replay keeps (applied by the client's recorders) ──────

/**
 * Attributes a `masked` replay keeps: the ones layout and styling need and
 * that never hold user text. Everything else — `title`, `alt`, `href`, `src`,
 * `placeholder`, `aria-label`, `id`, `value`, most `data-*` — is masked.
 * `class` and `style` stay so the replay is a styled layout rather than
 * unstyled boxes. rrweb's generated attributes that hold no user text stay
 * too: `_cssText`, the text of a stylesheet it inlined (the app's own CSS,
 * without which the player draws unstyled HTML), and the size, position and
 * scroll placeholders it records on blocked elements. `rr_dataURL`, `rr_src`
 * and `rr_media*` are masked.
 */
export const MASKED_REPLAY_KEPT_ATTRIBUTES: ReadonlySet<string> = new Set([
  "class",
  "style",
  "_csstext",
  "rr_width",
  "rr_height",
  "rr_left",
  "rr_top",
  "rr_position",
  "rr_transform",
  "rr_display",
  "rr_scrollleft",
  "rr_scrolltop",
  "rr_open_mode",
  "role",
  "type",
  "dir",
  "lang",
  "rel",
  "tabindex",
  "width",
  "height",
  "colspan",
  "rowspan",
  "disabled",
  "checked",
  "selected",
  "hidden",
  "open",
  "viewbox",
  "xmlns",
  "d",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "points",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "x",
  "y",
  "x1",
  "x2",
  "y1",
  "y2",
  "transform",
  "opacity",
  "aria-hidden",
  "aria-expanded",
  "aria-selected",
  "aria-checked",
  "aria-disabled",
  "aria-pressed",
  "aria-current",
  "aria-orientation",
  "data-state",
  "data-side",
  "data-align",
  "data-orientation",
  "data-disabled",
  "data-highlighted",
  "data-selected",
  "data-active",
  "data-open",
  "data-slot",
  "data-variant",
  "data-size",
]);

export const MASKED_ATTRIBUTE_VALUE = "***";

/**
 * `maskAttributeFn` at `masked`: a kept attribute keeps its value minus any
 * credential URL (`scrubCredentialsInText`, credential-urls.ts), and `style`
 * is masked as a style; every other attribute is masked.
 */
export function maskReplayAttribute(name: string, value: string): string {
  const key = name.toLowerCase();
  if (!MASKED_REPLAY_KEPT_ATTRIBUTES.has(key)) return MASKED_ATTRIBUTE_VALUE;
  return key === "style"
    ? maskReplayStyle(value)
    : scrubCredentialsInText(value);
}

/** Text masked the way rrweb masks it: every visible character a `*`. */
export function maskReplayText(text: string): string {
  return text.replace(/\S/g, "*");
}

/**
 * Elements whose content a `masked` replay never copies: media and embedded
 * documents. `svg image` is matched as an `image` element inside an SVG.
 */
export const MASKED_REPLAY_BLOCKED_TAGS: ReadonlySet<string> = new Set([
  "img",
  "picture",
  "video",
  "audio",
  "canvas",
  "iframe",
  "object",
  "embed",
  "image",
]);

// ── URL name scrubbing ─────────────────────────────────────────────────

const NAME_PLACEHOLDER = "[name]";
/** What `scrubSensitiveUrl` (shared/credential-url.ts) leaves behind. */
const REDACTED_PLACEHOLDER = "[redacted]";

/**
 * Path segments that are the app's own vocabulary: every literal segment of
 * the route table (`client/src/lib/app-routes.ts`) plus the prefixes replayed
 * network requests start with. Kept here, not derived from the route table,
 * because the relay scrubs with it too and cannot import client code;
 * `client/src/lib/__tests__/session-privacy.test.ts` fails when a route adds a
 * segment this list lacks.
 */
export const APP_ROUTE_WORDS: ReadonlySet<string> = new Set([
  "p",
  "api",
  "web",
  "v1",
  "mcp",
  "about",
  "access-requests",
  "api-keys",
  "appearance",
  "audit-log",
  "bench",
  "billing",
  "budget",
  "byok",
  "callback",
  "capabilities",
  "cases",
  "chat",
  "ci-evals",
  "client-config",
  "clients",
  "commit",
  "compare",
  "compatibility",
  "computer",
  "conformance",
  "create",
  "data-management",
  "discord",
  "edit",
  "embed",
  "environments",
  "eval-server",
  "evals",
  "evaluate",
  "preview",
  "personas",
  "evaluators",
  "events",
  "github",
  "github-checks",
  "home",
  "host-compare",
  "hosts",
  "integrations",
  "iterations",
  "learning",
  "login",
  "members",
  "models",
  "new",
  "oauth",
  "oauth-flow",
  "observability",
  "organizations",
  "plans",
  "playground",
  "plugins",
  "profile",
  "project-settings",
  "prompts",
  "readiness",
  "reconnect",
  "redeem",
  "registry",
  "reports",
  "resources",
  "results",
  "runs",
  "scenarios",
  "score",
  "secrets",
  "security",
  "servers",
  "sessions",
  "climbs",
  "settings",
  "shared",
  "sharing",
  "skills",
  "slack",
  "suite",
  "support",
  "swarms",
  "tasks",
  "test",
  "tools",
  "tracing",
  "triggers",
  "upgrade",
  "usage",
  "user-testing",
  "web-accounts",
  "webmcp",
  "xaa-flow",
]);

const HOST_PLACEHOLDER = "[host]";
/** Stands in for `[host]` while parsing, which a URL parser rejects. */
const HOST_SENTINEL = "host.scrub.invalid";

/**
 * Hosts a URL may keep: MCPJam's own, loopback, and the page's own origin
 * where there is one. Any other host — an MCP server's, a customer's CDN —
 * names something and becomes `[host]`.
 */
const APP_HOST_SUFFIXES = ["mcpjam.com", "caniuse.dev"];
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function isAppHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (LOOPBACK_HOSTS.has(host)) return true;
  if (
    APP_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`),
    )
  ) {
    return true;
  }
  const pageHost = (globalThis as { location?: { hostname?: unknown } })
    .location?.hostname;
  return typeof pageHost === "string" && pageHost.toLowerCase() === host;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Ids may stay: a document id says which record without saying what it is
 * called. Convex ids (lowercase base32, always with digits in practice),
 * UUIDs and plain numbers.
 */
export function isIdLike(value: string): boolean {
  return (
    /^\d+$/.test(value) ||
    UUID.test(value) ||
    (/^[0-9a-z]{25,40}$/.test(value) && /\d/.test(value))
  );
}

function scrubSegment(segment: string): string {
  if (
    !segment ||
    segment === NAME_PLACEHOLDER ||
    segment === REDACTED_PLACEHOLDER ||
    APP_ROUTE_WORDS.has(segment) ||
    isIdLike(segment)
  ) {
    return segment;
  }
  return NAME_PLACEHOLDER;
}

const KEY_PLACEHOLDER = "[key]";

/**
 * Query keys whose value is a credential, whatever it looks like: an OAuth
 * `code` or `state` can be a UUID or hex, which `isIdLike` would keep.
 */
const CREDENTIAL_QUERY_KEYS = new Set([
  "code",
  "state",
  "token",
  "t",
  "_token",
  "access_token",
  "id_token",
  "refresh_token",
  "key",
  "api_key",
  "apikey",
  "secret",
  "client_secret",
  "password",
  "sig",
  "signature",
  "auth",
  "authorization",
  "code_verifier",
  "code_challenge",
  "ticket",
  "otp",
  "nonce",
  "jwt",
]);

/**
 * Query keys the app's own URLs use. Any other key is masked too: a key can
 * be the name itself (`?zelda@example.com`).
 */
const KNOWN_QUERY_KEYS = new Set([
  "tab",
  "view",
  "page",
  "limit",
  "cursor",
  "before",
  "after",
  "sort",
  "order",
  "filter",
  "status",
  "plan",
  "interval",
  "surface",
  "flow",
  "mode",
  "step",
  "project",
  "projectId",
  "organizationId",
  "org",
  "session",
  "sessionId",
  "chatSessionId",
  "tabId",
  "sel",
  "compose",
  "host",
  "v",
  "ver",
  "version",
  "ip",
  "compression",
  "_",
  "error",
  "error_description",
  "redirect_uri",
  "resource",
  "code_challenge_method",
  "iss",
  "browser",
  "wire",
  "codec",
  "sharp",
  "installation_id",
  "accessVersion",
  "distinct_id",
  "q",
  "search",
  "privacy",
  "server",
  "run",
  "case",
  "suite",
  "target",
  "persona",
  "iteration",
  "checks",
  "compare",
  "compareTo",
  "insights",
  "replay",
  "importJob",
  "fromCommit",
  "fromEvalServer",
  "cwd",
  "dir",
  "_t",
]);

function scrubQueryParam(key: string, value: string): string {
  if (CREDENTIAL_QUERY_KEYS.has(key.toLowerCase())) {
    return `${encodeURIComponent(key)}=${REDACTED_PLACEHOLDER}`;
  }
  // A key the app does not use says nothing about its value, which may be a
  // credential under another name (`shareToken`), so both are masked.
  if (!KNOWN_QUERY_KEYS.has(key))
    return `${KEY_PLACEHOLDER}=${NAME_PLACEHOLDER}`;
  return `${encodeURIComponent(key)}=${
    isIdLike(value) ? encodeURIComponent(value) : NAME_PLACEHOLDER
  }`;
}

/**
 * Replace every name-like part of a URL — server names, project slugs, host
 * names, free-form query values, query keys the app does not use — with a
 * placeholder, keeping route words, ids, and MCPJam's own hosts
 * (`isAppHost`). Credential query values (`code`, `state`, `token`, …) are
 * always redacted, whatever their shape. The fragment and any userinfo
 * are dropped (they can hold anything, OAuth responses included). Credential
 * path segments go first, through the credential-URL sanitizer
 * (`scrubSensitiveUrl`), because a share token looks like an id. A value
 * that is not a URL or path loses only its credentials; one that fails to
 * parse becomes the placeholder. Idempotent.
 */
export function scrubNamesFromUrl(input: string): string {
  const isAbsolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(input);
  if (!isAbsolute && !input.startsWith("/")) return scrubSensitiveUrl(input);
  const value = scrubSensitiveUrl(input);
  try {
    const url = new URL(
      isAbsolute
        ? value.replace(
            /^([a-z][a-z0-9+.-]*:\/\/)\[host\]/i,
            `$1${HOST_SENTINEL}`,
          )
        : value,
      "http://scrub.invalid",
    );
    const path = url.pathname
      .split("/")
      .map((segment) => scrubSegment(decodeURIComponent(segment)))
      .join("/");
    const query = [...url.searchParams]
      .map(([key, param]) => scrubQueryParam(key, param))
      .join("&");
    const origin = !isAbsolute
      ? ""
      : `${url.protocol}//${
          url.hostname !== HOST_SENTINEL && isAppHost(url.hostname)
            ? url.host
            : HOST_PLACEHOLDER
        }`;
    return `${origin}${path}${query ? `?${query}` : ""}`;
  } catch {
    return NAME_PLACEHOLDER;
  }
}

const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>]+/g;

/** Text with every absolute http(s) URL in it `scrubNamesFromUrl`ed. */
export function scrubUrlsInText(text: string): string {
  return text.replace(URL_IN_TEXT, (url) => scrubNamesFromUrl(url));
}

/**
 * A host name (with or without a port): kept when it is MCPJam's own
 * (`isAppHost`), `[host]` otherwise. PostHog's `$direct` and other `$`
 * markers are kept.
 */
export function scrubHostname(host: string): string {
  if (host === "" || host.startsWith("$")) return host;
  try {
    const { hostname } = new URL(`https://${host}/`);
    return isAppHost(hostname) ? host : HOST_PLACEHOLDER;
  } catch {
    return HOST_PLACEHOLDER;
  }
}

/**
 * Any URL-shaped value, scrubbed: an absolute URL or path is
 * `scrubNamesFromUrl`ed; anything else becomes the placeholder. For fields
 * that are supposed to hold a URL but come from a payload nobody vouched for.
 */
export function scrubUntrustedUrl(value: unknown): string {
  if (typeof value !== "string") return NAME_PLACEHOLDER;
  const isAbsolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
  if (!isAbsolute && !value.startsWith("/")) return NAME_PLACEHOLDER;
  return scrubNamesFromUrl(value);
}

// ── Inline styles ──────────────────────────────────────────────────────

// A `url(...)`, its argument quoted or bare, or a quoted string: CSS's own
// tokens, closely enough to find every URL and string a style can hold.
const CSS_URL_OR_STRING =
  /url\(\s*("(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'|(?:[^"'()\s\\]|\\[\s\S])*)\s*\)|"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'/gi;
// A quoted string that could be a URL or a file name (`image-set("a.png")`).
const URL_LIKE_STRING = /[/:.]/;

function cssTokenValue(token: string): string {
  const quoted = token.startsWith('"') || token.startsWith("'");
  return (quoted ? token.slice(1, -1) : token).replace(/\\([\s\S])/g, "$1");
}

/**
 * An inline `style` value, masked for a replay. A masked replay keeps `style`
 * for layout, but a style can name the customer's host and files (an MCP
 * server's icon drawn as a CSS mask, an avatar as a background) or carry text
 * in a string (a custom property's label, a brand font). Every `url(...)`
 * argument, and every quoted string that could be a URL (`image-set("…")`),
 * is `scrubUntrustedUrl`ed; every other quoted string is masked like text. A
 * value with an unparsed `url(`, quote or escape left over is masked whole.
 */
export function maskReplayStyle(style: string): string {
  if (!/url\(|["'\\]/i.test(style)) return style;
  const scrubbed = style.replace(
    CSS_URL_OR_STRING,
    (token: string, urlArgument: string | undefined) => {
      if (urlArgument !== undefined) {
        const url = scrubUntrustedUrl(cssTokenValue(urlArgument));
        return `url(${JSON.stringify(url)})`;
      }
      const value = cssTokenValue(token);
      return JSON.stringify(
        URL_LIKE_STRING.test(value)
          ? scrubUntrustedUrl(value)
          : maskReplayText(value),
      );
    },
  );
  const rest = scrubbed.replace(CSS_URL_OR_STRING, "");
  return /url\(|["'\\]/i.test(rest) ? MASKED_ATTRIBUTE_VALUE : scrubbed;
}
