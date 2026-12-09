/**
 * Checks a definition's `auth` section: its shape, then the rules that tie its
 * fields to each other and to the mock's tools. Each issue names the field and
 * the fix. `validateMockDefinition` calls this, so the Inspector's REST route
 * checks every save before it is stored.
 */
import { z } from "zod";
import { MOCK_AUTH_FAULT_IDS, type MockAuthFaultId } from "./faults.js";
import {
  MOCK_AUTH_ASK,
  MOCK_AUTH_CHALLENGES,
  MOCK_AUTH_CLIENT_AUTH_METHODS,
  MOCK_AUTH_LIMITS as L,
  MOCK_AUTH_NOT_MOCKED,
  MOCK_AUTH_SOURCES,
} from "./read-auth.js";
import type { MockAuth } from "./types.js";

export type AuthIssue = {
  /** `unchecked` is a note, not a refusal: something could not be checked. */
  code: "invalid_type" | "invalid_value" | "unknown_field" | "unchecked";
  path: string;
  message: string;
};

export interface AuthCheckContext {
  /** The definition's `tools` map, as given. */
  definitionTools: unknown;
  /**
   * The tool names of the version's saved listing of the real server, `[]`
   * when it has none. Undefined when the caller cannot read it: a `tools` key
   * the definition does not name is then accepted, and reported to `note`.
   */
  listedTools?: readonly string[];
  /** Gets what was accepted without a check (code `unchecked`). */
  note?: (issue: AuthIssue) => void;
}

/** RFC 6749 section 3.3: `scope-token = 1*( %x21 / %x23-5B / %x5D-7E )`. */
const SCOPE_TOKEN = /^[\x21\x23-\x5B\x5D-\x7E]+$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const REPEAT = { error: "lists a name twice. Remove the repeat" };
const unique = (list: string[]) => new Set(list).size === list.length;
const names = z.array(z.string()).refine(unique, REPEAT);

function redirectUriOk(uri: string): boolean {
  if (!URL.canParse(uri) || uri.includes("#")) return false;
  const url = new URL(uri);
  return (
    url.protocol === "https:" ||
    (url.protocol === "http:" && LOOPBACK.has(url.hostname))
  );
}

const scope = z.strictObject({
  name: z.string().max(L.maxScopeNameLength).regex(SCOPE_TOKEN, {
    error:
      'must be a scope token: printable characters with no spaces, quotes or backslashes, such as "orders:read"',
  }),
  description: z.string().trim().min(1),
  implies: names.optional(),
});
const redirectUri = z.string().refine(redirectUriOk, {
  error:
    "must be an absolute https URI, or http on localhost, 127.0.0.1 or [::1], with no fragment",
});
const client = z.strictObject({
  clientId: z.string().trim().min(1),
  name: z.string().optional(),
  redirectUris: z.array(redirectUri).min(1),
  authMethod: z.enum(MOCK_AUTH_CLIENT_AUTH_METHODS).optional(),
});
const limit = (min: number, max: number) =>
  z.int().min(min).max(max).optional();

const authSchema = z.strictObject({
  ask: z.enum(MOCK_AUTH_ASK).optional(),
  challenge: z.enum(MOCK_AUTH_CHALLENGES).optional(),
  scopes: z
    .array(scope)
    .min(L.minScopes)
    .max(L.maxScopes)
    .refine((list) => unique(list.map((s) => s.name)), REPEAT),
  baseScopes: names.optional(),
  tools: z
    .record(
      z.string(),
      z.union([z.literal("public"), names], {
        error: 'must be "public" or a list of scopes',
      })
    )
    .optional(),
  anonymousLiveCalls: names.optional(),
  registration: z
    .strictObject({
      dynamic: z.boolean().optional(),
      clientIdMetadataDocuments: z.boolean().optional(),
      preregistered: z
        .array(client)
        .refine((list) => unique(list.map((c) => c.clientId)), REPEAT)
        .optional(),
    })
    .optional(),
  tokens: z
    .strictObject({
      accessTokenSeconds: limit(
        L.minAccessTokenSeconds,
        L.maxAccessTokenSeconds
      ),
      refreshTokens: z.boolean().optional(),
      refreshTokenDays: limit(L.minRefreshTokenDays, L.maxRefreshTokenDays),
    })
    .optional(),
  faults: z
    .array(z.enum(MOCK_AUTH_FAULT_IDS))
    .refine(unique, REPEAT)
    .optional(),
  copiedFrom: z
    .strictObject({
      serverId: z.string(),
      capturedAt: z.number(),
      sources: z.record(z.string(), z.enum(MOCK_AUTH_SOURCES)),
      notMocked: z.array(z.enum(MOCK_AUTH_NOT_MOCKED)),
      snapshot: z.unknown().optional(),
    })
    .optional(),
});

// prettier-ignore
const WORDS: Record<string, string> = { string: "a string", number: "a number", int: "a whole number", boolean: "true or false", array: "a list", object: "an object" };

/** One shape issue, as a sentence that starts with the field's path. */
function shapeIssue(issue: z.core.$ZodIssue, root: string): AuthIssue {
  const path = [root, ...issue.path.map(String)].join(".");
  const say = (code: AuthIssue["code"], text: string): AuthIssue => ({
    code,
    path,
    message: `${path} ${text}.`,
  });
  const origin = "origin" in issue ? issue.origin : "";
  const size = (edge: string, n: unknown) =>
    origin === "number" || origin === "int"
      ? `must be ${edge} ${String(n)}`
      : `must have ${edge} ${String(n)} ${origin === "array" ? "item" : "character"}${n === 1 ? "" : "s"}`;
  switch (issue.code) {
    case "unrecognized_keys":
      return say(
        "unknown_field",
        `has unknown fields ${issue.keys.join(", ")}. Remove them`
      );
    case "invalid_type":
      return say(
        "invalid_type",
        `must be ${WORDS[issue.expected] ?? issue.expected}`
      );
    case "invalid_value":
      return say(
        "invalid_value",
        `must be one of ${issue.values.map((v) => JSON.stringify(v)).join(", ")}`
      );
    case "too_small":
      return say("invalid_value", size("at least", issue.minimum));
    case "too_big":
      return say("invalid_value", size("at most", issue.maximum));
    default:
      return say("invalid_value", issue.message);
  }
}

/** The setting a fault needs to have any effect, when these settings lack it. */
function faultNeeds(id: MockAuthFaultId, auth: MockAuth): string | undefined {
  const toolResult = auth.challenge === "tool-result";
  const access = auth.tokens?.accessTokenSeconds ?? L.defaultAccessTokenSeconds;
  // prettier-ignore
  const needs: Partial<Record<MockAuthFaultId, [boolean, string]>> = {
    "challenge-as-string": [toolResult, 'auth.challenge "tool-result"'],
    "no-error-description": [toolResult, 'auth.challenge "tool-result"'],
    "insufficient-scope-as-401": [!toolResult, 'auth.challenge "http"'],
    "no-scope-in-403": [!toolResult, 'auth.challenge "http"'],
    "refresh-refused": [auth.tokens?.refreshTokens !== false, "auth.tokens.refreshTokens on"],
    "registration-refused": [auth.registration?.dynamic !== false, "auth.registration.dynamic on"],
    "no-implied-scopes": [auth.scopes.some((s) => (s.implies ?? []).length > 0), "a scope with implies"],
    "early-expiry": [access > L.minAccessTokenSeconds, `auth.tokens.accessTokenSeconds above ${L.minAccessTokenSeconds}`],
  };
  const need = needs[id];
  return need && !need[0] ? need[1] : undefined;
}

/** A cycle through `implies`, as the scopes along it, or undefined. */
function findCycle(auth: MockAuth): string[] | undefined {
  const implies = new Map(auth.scopes.map((s) => [s.name, s.implies ?? []]));
  const done = new Set<string>();
  const visit = (name: string, trail: string[]): string[] | undefined => {
    if (trail.includes(name))
      return [...trail.slice(trail.indexOf(name)), name];
    if (done.has(name)) return undefined;
    for (const next of implies.get(name) ?? []) {
      const found = visit(next, [...trail, name]);
      if (found) return found;
    }
    done.add(name);
    return undefined;
  };
  for (const name of implies.keys()) {
    const found = visit(name, []);
    if (found) return found;
  }
  return undefined;
}

/** A `tools` entry: its key names a tool the mock lists, and `"public"` fits the settings. */
function checkToolRule(
  auth: MockAuth,
  tool: string,
  context: AuthCheckContext,
  bad: (path: string, message: string) => void
) {
  const path = `tools.${tool}`;
  const definition = (context.definitionTools ?? {}) as Record<
    string,
    { hidden?: unknown; state?: unknown }
  >;
  const entry = Object.hasOwn(definition, tool) ? definition[tool] : undefined;
  if (entry?.hidden === true) {
    bad(
      path,
      "names a tool the definition hides, so no client can call it. Remove it, or stop hiding the tool."
    );
  } else if (
    !entry &&
    context.listedTools &&
    !context.listedTools.includes(tool)
  ) {
    bad(
      path,
      `names "${tool}", which the mock does not list. Use the name a client sees, or remove it.`
    );
  } else if (!entry && !context.listedTools) {
    const message = `auth.${path} names "${tool}", which the definition does not, and the real server's saved listing could not be read, so the name was not checked. A name the mock does not list has no effect.`;
    context.note?.({ code: "unchecked", path: `auth.${path}`, message });
  }
  if (auth.tools?.[tool] !== "public") return;
  if ((auth.ask ?? "on-connect") !== "when-needed")
    bad(
      path,
      `is "public", but a mock that asks for sign-in on connect has no public tools. Set auth.ask to "when-needed", or list the scopes the tool needs.`
    );
  else if (entry?.state !== undefined)
    bad(
      path,
      `is "public", but "${tool}" answers from the mock's records, which belong to a signed-in test identity. List the scopes it needs instead.`
    );
}

/** The rules between fields, on a section whose shape is valid. */
function checkRules(
  auth: MockAuth,
  context: AuthCheckContext,
  add: (issue: AuthIssue) => void
): void {
  const bad = (path: string, message: string) =>
    add({
      code: "invalid_value",
      path: `auth.${path}`,
      message: `auth.${path} ${message}`,
    });
  const declared = new Set(auth.scopes.map((s) => s.name));
  const scopesIn = (path: string, list: readonly string[] | undefined) =>
    list?.forEach((name, i) => {
      if (!declared.has(name))
        bad(
          `${path}.${i}`,
          `names "${name}", which auth.scopes does not declare. Declare it, or remove it.`
        );
    });
  auth.scopes.forEach((s, i) => scopesIn(`scopes.${i}.implies`, s.implies));
  const cycle = findCycle(auth);
  if (cycle)
    bad(
      "scopes",
      `imply each other in a cycle (${cycle.join(" -> ")}). Remove one of those implies.`
    );
  scopesIn("baseScopes", auth.baseScopes);
  for (const [tool, rule] of Object.entries(auth.tools ?? {})) {
    if (rule !== "public") scopesIn(`tools.${tool}`, rule);
    checkToolRule(auth, tool, context, bad);
  }
  auth.anonymousLiveCalls?.forEach((tool, i) => {
    if (auth.tools?.[tool] !== "public")
      bad(
        `anonymousLiveCalls.${i}`,
        `names "${tool}", which is not a public tool, so anonymous callers never reach it. Set auth.tools.${tool} to "public", or remove it.`
      );
  });
  const reg = auth.registration ?? {};
  if (
    reg.dynamic === false &&
    reg.clientIdMetadataDocuments === false &&
    !reg.preregistered?.length
  )
    bad(
      "registration",
      "turns off every way to register, so no client could sign in. Turn on dynamic or clientIdMetadataDocuments, or add a preregistered client."
    );
  const tokens = auth.tokens ?? {};
  const access = tokens.accessTokenSeconds ?? L.defaultAccessTokenSeconds;
  if (
    tokens.refreshTokens !== false &&
    (tokens.refreshTokenDays ?? L.defaultRefreshTokenDays) * 86400 <= access
  )
    bad(
      "tokens.refreshTokenDays",
      "must outlast the access token. Raise it, or shorten tokens.accessTokenSeconds."
    );
  auth.faults?.forEach((id, i) => {
    const needs = faultNeeds(id, auth);
    if (needs)
      bad(
        `faults.${i}`,
        `is "${id}", which has no effect without ${needs}. Change that setting, or remove the fault.`
      );
  });
}

/** Checks `value` as a definition's `auth` section. Refusals go to `add`. */
export function checkMockAuth(
  value: unknown,
  context: AuthCheckContext,
  add: (issue: AuthIssue) => void
): void {
  if (value === null) {
    add({
      code: "invalid_type",
      path: "auth",
      message:
        "auth must be an object. To turn sign-in off, remove auth instead of setting it to null.",
    });
    return;
  }
  const parsed = authSchema.safeParse(value);
  if (!parsed.success)
    parsed.error.issues.forEach((issue) => add(shapeIssue(issue, "auth")));
  else checkRules(parsed.data, context, add);
}
