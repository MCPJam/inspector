/**
 * The sign-in gate: what a mock with an `auth` section does with one request
 * before its MCP handler runs. The decision is pure, so the hosted Inspector's
 * HTTP door and `buildMock` reach the same answer from the same inputs.
 */
import type { MockDefinition } from "../definition-types.js";
import {
  insufficientScopeChallenge,
  toolResultChallenge,
  unauthorizedChallenge,
} from "./challenge.js";
import type { MockHttpChallenge } from "./challenge.js";
import { mockAuthFaultOn } from "./fault-effects.js";
import { mockChallengeMetadataUrl } from "./metadata.js";
import { missingMockScopes, mockToolRule } from "./read-auth.js";
import type { MockAuthSettings } from "./read-auth.js";

/** The person a mock token names, as the token door's `signIn` answer gives it. */
export interface MockAuthCaller {
  /** As granted. The gate expands `implies`. */
  scopes: readonly string[];
  /** `{{auth.subject}}`: the test identity's subject. */
  subject: string;
  /** `{{auth.email}}`. */
  email?: string;
  /** `{{auth.name}}`. */
  name?: string;
}

export interface MockAuthGateInput {
  settings: MockAuthSettings;
  /** The request's parsed JSON body: one JSON-RPC message, a batch, or undefined (no body, or not JSON). */
  body: unknown;
  /** The signed-in caller, or undefined for a request with no token. */
  caller: MockAuthCaller | undefined;
  /** The resource metadata URL every challenge points at (`mockAuthUrls(...).resourceMetadata`). */
  resourceMetadata: string;
  /**
   * The definition, when the host has it. A public tool whose answers touch
   * records is then challenged like a protected one, since records belong to
   * a test identity. Without it (an `on-connect` door holding only the
   * descriptor), no anonymous tool call passes anyway.
   */
  definition?: Pick<MockDefinition, "tools">;
}

export type MockAuthDecision =
  | { kind: "pass" }
  /** A 401 (no token) or 403 (`insufficient_scope`) with `WWW-Authenticate`. */
  | { kind: "http"; challenge: MockHttpChallenge }
  /** A token-less `initialize` from a client older than sign-in discovery. */
  | { kind: "revision"; id: unknown; requested: string }
  /** A `tools/call` answered with `_meta["mcp/www_authenticate"]`; the tool handler returns it. */
  | { kind: "tool-result"; result: ReturnType<typeof toolResultChallenge> };

/** The first revision whose clients find sign-in from a challenge (resource metadata, RFC 9728). */
export const MOCK_AUTH_MIN_REVISION = "2025-06-18";
const SIGN_IN_REVISIONS = ["2025-06-18", "2025-11-25", "2026-07-28"];

/**
 * Methods anyone may send to a `when-needed` mock: they reveal what the mock
 * lists, never what it holds. `server/discover` is the 2026-07-28 handshake;
 * `subscriptions/listen` is open only for list changes (see `listenNeeds`).
 */
const OPEN_METHODS = new Set([
  "initialize",
  "ping",
  "server/discover",
  "subscriptions/listen",
  "tools/list",
  "prompts/list",
  "resources/list",
  "resources/templates/list",
]);

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * What a call to `tool` needs: `"open"` for a public tool, else the scopes. A
 * public tool whose answers touch records needs the base scopes, as
 * validation already refuses it.
 */
export function mockToolRequirement(
  settings: MockAuthSettings,
  tool: string,
  definition?: Pick<MockDefinition, "tools">
): "open" | readonly string[] {
  const rule = mockToolRule(settings, tool);
  if (rule !== "public") return rule;
  const entry = definition?.tools?.[tool];
  return entry?.state ? settings.baseScopes : "open";
}

/**
 * A listen that names `resourceSubscriptions` replaces `resources/subscribe`,
 * so it needs the base scopes as that method does; list changes stay open.
 */
function listenNeeds(
  settings: MockAuthSettings,
  params: unknown
): "open" | readonly string[] {
  const filter = isObj(params) ? params.notifications : undefined;
  const uris = isObj(filter) ? filter.resourceSubscriptions : undefined;
  return Array.isArray(uris) && uris.length > 0 ? settings.baseScopes : "open";
}

/**
 * What one message needs. A response or a notification changes nothing a
 * sign-in protects. v1 has no `auth.resources` or `auth.prompts`, so reading a
 * resource or getting a prompt needs the base scopes, as every other method does.
 */
function requirement(
  input: Omit<MockAuthGateInput, "body">,
  message: Obj
): "open" | readonly string[] {
  const { method } = message;
  if (typeof method !== "string" || !("id" in message)) return "open";
  if (method === "subscriptions/listen")
    return listenNeeds(input.settings, message.params);
  if (OPEN_METHODS.has(method)) return "open";
  if (method === "tools/call") {
    const name = isObj(message.params) ? message.params.name : undefined;
    if (typeof name === "string") {
      return mockToolRequirement(input.settings, name, input.definition);
    }
  }
  return input.settings.baseScopes;
}

/** The scopes in `needed` the caller lacks. `no-implied-scopes` counts only scopes granted by name. */
function missingScopes(
  settings: MockAuthSettings,
  needed: readonly string[],
  granted: readonly string[]
): string[] {
  return mockAuthFaultOn(settings.faults, "no-implied-scopes")
    ? needed.filter((scope) => !granted.includes(scope))
    : missingMockScopes(settings, needed, granted);
}

function what(message: Obj): string {
  const name = isObj(message.params) ? message.params.name : undefined;
  if (message.method === "tools/call" && typeof name === "string")
    return `call ${name}`;
  return typeof message.method === "string"
    ? `use ${message.method}`
    : "use this mock";
}

function decideMessage(
  input: Omit<MockAuthGateInput, "body">,
  message: unknown
): MockAuthDecision {
  const { settings, caller } = input;
  const { faults } = settings;
  const resourceMetadata = mockChallengeMetadataUrl(
    settings,
    input.resourceMetadata
  );
  // `one-scope-at-a-time` asks for the first missing scope only; the next
  // retry is challenged for the next one.
  const oneAtATime = mockAuthFaultOn(faults, "one-scope-at-a-time");
  if (!isObj(message)) {
    // Not JSON-RPC: the handler refuses it, unless the mock asks before anything.
    return caller || settings.ask === "when-needed"
      ? { kind: "pass" }
      : {
          kind: "http",
          challenge: unauthorizedChallenge({
            resourceMetadata,
            scopes: settings.baseScopes,
            faults,
          }),
        };
  }
  const toolCall = message.method === "tools/call";
  const byToolResult = toolCall && settings.challenge === "tool-result";
  const needs = requirement(input, message);
  if (!caller) {
    const params = isObj(message.params) ? message.params : {};
    const version = params.protocolVersion;
    if (
      message.method === "initialize" &&
      typeof version === "string" &&
      version < MOCK_AUTH_MIN_REVISION
    ) {
      return { kind: "revision", id: message.id, requested: version };
    }
    if (needs === "open" && settings.ask === "when-needed")
      return { kind: "pass" };
    const all = needs === "open" ? settings.baseScopes : needs;
    const scopes = oneAtATime ? all.slice(0, 1) : all;
    const description = `Sign in to ${what(message)}, then try again.`;
    const challenge = { resourceMetadata, scopes, description, faults };
    if (byToolResult && settings.ask === "when-needed") {
      return { kind: "tool-result", result: toolResultChallenge(challenge) };
    }
    return { kind: "http", challenge: unauthorizedChallenge(challenge) };
  }
  if (needs === "open") return { kind: "pass" };
  const missing = missingScopes(settings, needs, caller.scopes);
  if (missing.length === 0) return { kind: "pass" };
  const asked = oneAtATime ? missing.slice(0, 1) : missing;
  // 2026-07-28 asks for every scope the call needs in one challenge. The
  // granted ones are added so a new sign-in keeps what works now.
  const scopes = [
    ...new Set([...(oneAtATime ? asked : needs), ...caller.scopes]),
  ];
  const description = `To ${what(message)}, your sign-in also needs ${asked.join(", ")}. Sign in again and grant ${asked.length === 1 ? "it" : "them"}, then try again.`;
  const challenge = { resourceMetadata, scopes, description, faults };
  if (byToolResult) {
    return { kind: "tool-result", result: toolResultChallenge(challenge) };
  }
  return { kind: "http", challenge: insufficientScopeChallenge(challenge) };
}

/**
 * The gate's decision for a whole request body. A batch is refused by its
 * first refused message. A tool-result challenge is left to the tool handler
 * (`mockToolCallChallenge`), so at this level it passes.
 */
export function decideMockAuth(input: MockAuthGateInput): MockAuthDecision {
  const messages = Array.isArray(input.body) ? input.body : [input.body];
  for (const message of messages) {
    const decision = decideMessage(input, message);
    if (decision.kind === "http" || decision.kind === "revision")
      return decision;
  }
  return { kind: "pass" };
}

/** The tool-result challenge for one `tools/call`, or undefined when the call may go on. */
export function mockToolCallChallenge(
  input: Omit<MockAuthGateInput, "body">,
  tool: string
): ReturnType<typeof toolResultChallenge> | undefined {
  const decision = decideMessage(input, {
    jsonrpc: "2.0",
    id: 0,
    method: "tools/call",
    params: { name: tool },
  });
  return decision.kind === "tool-result" ? decision.result : undefined;
}

/** The request's JSON body, or undefined when it has none or it is not JSON. The request stays readable. */
export async function readMockRequestBody(request: Request): Promise<unknown> {
  if (request.method !== "POST") return undefined;
  try {
    return JSON.parse(await request.clone().text()) as unknown;
  } catch {
    // Not JSON: the MCP handler answers it with a parse error.
    return undefined;
  }
}

/** The HTTP response for a refusing decision: a challenge, or the JSON-RPC revision error. */
export function mockAuthResponse(
  decision: Extract<MockAuthDecision, { kind: "http" | "revision" }>
): Response {
  if (decision.kind === "http") {
    const { status, wwwAuthenticate, body } = decision.challenge;
    return Response.json(body, {
      status,
      ...(wwwAuthenticate && {
        headers: { "WWW-Authenticate": wwwAuthenticate },
      }),
    });
  }
  // No challenge here: a 2025-03-26 client would look for its authorization
  // server at the origin root, where MCPJam's is not.
  const error = {
    code: -32602,
    message: `This mock asks for sign-in, which needs protocol revision ${MOCK_AUTH_MIN_REVISION} or later, and the client asked for ${decision.requested}. Connect with ${MOCK_AUTH_MIN_REVISION} or later.`,
    data: { supported: SIGN_IN_REVISIONS, requested: decision.requested },
  };
  const id =
    typeof decision.id === "string" || typeof decision.id === "number"
      ? decision.id
      : null;
  return Response.json({ jsonrpc: "2.0", id, error }, { status: 400 });
}
