/**
 * How a mock's `auth` section is filled from what a real server publishes:
 * each copied value, where it came from, and what the mock cannot play. Pure,
 * so create, refresh and the tests share one reading of the facts that
 * `sign-in-capture.ts` gathers.
 *
 * Values are keyed by path ("ask", "scopes", "tools.<name>",
 * "registration.dynamic", ...). The same keys name `copiedFrom.sources` and
 * `copiedFrom.snapshot.values`, which is what lets a refresh tell a value
 * nobody touched from one someone edited.
 */
import { parseBearerAuthenticateParameters, type ToolSecuritySchemeResolution } from "@mcpjam/sdk";
import { MOCK_AUTH_LIMITS as L, type MockAuth } from "@mcpjam/sdk/mocks";

type CopiedFrom = NonNullable<MockAuth["copiedFrom"]>;
type Source = CopiedFrom["sources"][string];
type NotMocked = CopiedFrom["notMocked"][number];
type Obj = Record<string, unknown>;

/** What capture read from the real server, with no credential except where noted. */
export type SignInFacts = {
  serverId: string;
  capturedAt: number;
  /** The real server answered `initialize` with no token. */
  answersWithoutToken: boolean;
  /** The challenge `initialize` got, when it got one. */
  wwwAuthenticate?: string;
  resourceMetadata?: Obj;
  authorizationServerMetadata?: Obj;
  /** Each tool's `securitySchemes`, from a listing every member may see. */
  toolSchemes: Record<string, ToolSecuritySchemeResolution>;
  /** From the person's own stored sign-in to the real server. */
  accessTokenSeconds?: number;
};

/** The copied values and their sources, before they become a section. */
export type CopiedSignIn = {
  values: Record<string, unknown>;
  sources: Record<string, Source>;
  notMocked: NotMocked[];
};

/** `copiedFrom.snapshot`: the values as copied, and what capture cannot see. */
export type SignInSnapshot = { values: Record<string, unknown>; unknown: string[] };

const SCOPE_TOKEN = /^[\x21\x23-\x5B\x5D-\x7E]+$/;
const XAA_GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const XAA_PROFILE = "urn:ietf:params:oauth:grant-profile:id-jag";

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

function scopeNames(...lists: string[][]): string[] {
  const valid = lists.flat().filter((name) => name.length <= L.maxScopeNameLength && SCOPE_TOKEN.test(name));
  return [...new Set(valid)];
}

/** The scopes a tool's `oauth2` schemes name, or undefined when it declares none. */
function oauthScopes(resolution: ToolSecuritySchemeResolution): string[] | undefined {
  const oauth = resolution.schemes.filter((scheme) => scheme.type === "oauth2");
  return oauth.length > 0 ? scopeNames(...oauth.map((scheme) => scheme.scopes ?? [])) : undefined;
}

/** The ways of signing in the mock does not play, by what the metadata advertises. */
export function notMockedBy(facts: Pick<SignInFacts, "resourceMetadata" | "authorizationServerMetadata">): NotMocked[] {
  const as = facts.authorizationServerMetadata ?? {};
  const grants = strings(as.grant_types_supported);
  const out: NotMocked[] = [];
  if (grants.includes(XAA_GRANT) || strings(as.authorization_grant_profiles_supported).includes(XAA_PROFILE)) {
    out.push("enterprise-managed-authorization");
  }
  if (grants.includes("client_credentials") && !grants.includes("authorization_code")) out.push("client-credentials");
  if (strings(as.dpop_signing_alg_values_supported).length > 0 || facts.resourceMetadata?.dpop_bound_access_tokens_required === true) {
    out.push("dpop");
  }
  return out;
}

/** Whether the real server asks for sign-in at all, as anyone can tell. */
export function asksForSignIn(facts: SignInFacts): boolean {
  return (
    !facts.answersWithoutToken ||
    facts.resourceMetadata !== undefined ||
    Object.values(facts.toolSchemes).some((resolution) => oauthScopes(resolution) !== undefined)
  );
}

/**
 * The values capture copies, or undefined when the real server publishes no
 * scope at all (a section needs one, and capture never invents one).
 * `tokens.refreshTokens` comes from the authorization server's grant types:
 * the stored sign-in's `hasRefreshToken` does not reach the Inspector.
 */
export function copySignIn(facts: SignInFacts): CopiedSignIn | undefined {
  const values: Record<string, unknown> = {};
  const sources: Record<string, Source> = {};
  const copy = (path: string, value: unknown, source: Source) => {
    values[path] = value;
    sources[path] = source;
  };
  const prm = scopeNames(strings(facts.resourceMetadata?.scopes_supported));
  const challenged = scopeNames((parseBearerAuthenticateParameters(facts.wwwAuthenticate).scope ?? "").split(" ").filter(Boolean));
  const byTool = Object.entries(facts.toolSchemes).map(([tool, resolution]) => [tool, resolution] as const);
  const toolScopes = scopeNames(...byTool.map(([, resolution]) => oauthScopes(resolution) ?? []));
  const [primary, source]: [string[], Source] =
    prm.length > 0 ? [prm, "protected-resource-metadata"] : challenged.length > 0 ? [challenged, "challenge"] : [toolScopes, "tool-list"];
  const scopes = scopeNames(primary, toolScopes).slice(0, L.maxScopes);
  if (scopes.length === 0) return undefined;
  copy("scopes", scopes.map((name) => ({ name, description: `The real server's ${name} scope.` })), source);
  const ask = facts.answersWithoutToken ? "when-needed" : "on-connect";
  copy("ask", ask, "challenge");
  // What a client asks for at connect: the challenge's scope, else every scope the resource lists.
  if (ask === "on-connect") {
    const base = challenged.length > 0 ? challenged : prm;
    if (base.length > 0) copy("baseScopes", base.filter((name) => scopes.includes(name)), challenged.length > 0 ? "challenge" : "protected-resource-metadata");
  }
  for (const [tool, resolution] of byTool) {
    const needs = oauthScopes(resolution);
    const open = resolution.schemes.some((scheme) => scheme.type === "noauth");
    if (open && ask === "when-needed") copy(`tools.${tool}`, "public", "tool-list");
    else if (needs) copy(`tools.${tool}`, needs.filter((name) => scopes.includes(name)), "tool-list");
  }
  const as = facts.authorizationServerMetadata;
  if (as) {
    const dynamic = typeof as.registration_endpoint === "string";
    const cimd = as.client_id_metadata_document_supported === true;
    // A server that registers neither way takes only clients it knows; the mock keeps its defaults.
    if (dynamic || cimd) {
      copy("registration.dynamic", dynamic, "authorization-server-metadata");
      copy("registration.clientIdMetadataDocuments", cimd, "authorization-server-metadata");
    }
    if (Array.isArray(as.grant_types_supported)) {
      copy("tokens.refreshTokens", strings(as.grant_types_supported).includes("refresh_token"), "authorization-server-metadata");
    }
  }
  const seconds = facts.accessTokenSeconds;
  if (seconds !== undefined && seconds >= L.minAccessTokenSeconds && seconds <= L.maxAccessTokenSeconds) {
    copy("tokens.accessTokenSeconds", seconds, "your-sign-in");
  }
  return { values, sources, notMocked: notMockedBy(facts) };
}

const GROUPS = new Set(["tools", "registration", "tokens"]);

/** A value of `auth` by capture's path. */
export function readPath(auth: Obj, path: string): unknown {
  const dot = path.indexOf(".");
  if (dot < 0) return auth[path];
  const group = auth[path.slice(0, dot)];
  return group && typeof group === "object" ? (group as Obj)[path.slice(dot + 1)] : undefined;
}

/** `auth` with one path set; `undefined` removes it, and an emptied group with it. */
export function writePath(auth: Obj, path: string, value: unknown): Obj {
  const dot = path.indexOf(".");
  const head = dot < 0 ? path : path.slice(0, dot);
  if (dot < 0 || !GROUPS.has(head)) {
    const { [path]: _old, ...rest } = auth;
    return value === undefined ? rest : { ...rest, [path]: value };
  }
  const { [path.slice(dot + 1)]: _old, ...group } = (auth[head] ?? {}) as Obj;
  const next = value === undefined ? group : { ...group, [path.slice(dot + 1)]: value };
  const { [head]: _group, ...rest } = auth;
  return Object.keys(next).length > 0 ? { ...rest, [head]: next } : rest;
}

/** The `auth` section for copied values, with where each came from. */
export function copiedSection(copied: CopiedSignIn, serverId: string, capturedAt: number): MockAuth {
  let auth: Obj = {};
  for (const [path, value] of Object.entries(copied.values)) auth = writePath(auth, path, value);
  const snapshot: SignInSnapshot = { values: copied.values, unknown: ["challenge"] };
  const copiedFrom: CopiedFrom = { serverId, capturedAt, sources: copied.sources, notMocked: copied.notMocked, snapshot };
  return { ...(auth as Omit<MockAuth, "copiedFrom">), copiedFrom };
}

/** The copy without the paths a check refused, for a definition that conflicts with them. */
export function withoutPaths(copied: CopiedSignIn, paths: string[]): CopiedSignIn {
  const keep = (key: string) => !paths.includes(key);
  return {
    ...copied,
    values: Object.fromEntries(Object.entries(copied.values).filter(([key]) => keep(key))),
    sources: Object.fromEntries(Object.entries(copied.sources).filter(([key]) => keep(key))),
  };
}
