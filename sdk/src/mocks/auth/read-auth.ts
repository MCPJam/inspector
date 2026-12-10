/**
 * A mock's `auth` section: its stored shape, a reader that fills in every
 * default, and the scope questions the gate, the authorization server and run
 * creation share. The reader trusts the shape, which the SDK validator checked
 * before the version was saved.
 *
 * Self-contained on purpose: the backend keeps a pinned copy of this file
 * (`convex/lib/mirrors.json`), so it imports nothing and stays within ES2021.
 * Change both or neither.
 */

export const MOCK_AUTH_ASK = ["on-connect", "when-needed"] as const;
export const MOCK_AUTH_CHALLENGES = ["http", "tool-result"] as const;
// prettier-ignore
export const MOCK_AUTH_CLIENT_AUTH_METHODS = ["none", "client_secret_basic", "client_secret_post"] as const;
// prettier-ignore
export const MOCK_AUTH_SOURCES = ["protected-resource-metadata", "authorization-server-metadata", "challenge", "tool-list", "your-sign-in"] as const;
// prettier-ignore
export const MOCK_AUTH_NOT_MOCKED = ["enterprise-managed-authorization", "client-credentials", "dpop"] as const;

/** Defaults and ranges. The validator refuses a value outside a range. */
export const MOCK_AUTH_LIMITS = {
  minScopes: 1,
  maxScopes: 50,
  maxScopeNameLength: 100,
  defaultAccessTokenSeconds: 3600,
  minAccessTokenSeconds: 60,
  maxAccessTokenSeconds: 86400,
  defaultRefreshTokenDays: 30,
  minRefreshTokenDays: 1,
  maxRefreshTokenDays: 90,
} as const;

/** A tool's rule: `"public"` needs no sign-in; a list names the scopes it needs. */
export type MockAuthToolRule = "public" | string[];

/** The `auth` section as stored. Tools only: in v1 a `resources/read` or `prompts/get` needs the base scopes. */
export interface MockAuthSection {
  /** Default `"on-connect"`. `"when-needed"` lets a client list and call public tools first. */
  ask?: (typeof MOCK_AUTH_ASK)[number];
  /** Default `"http"` (a 401 or 403). `"tool-result"` answers a tool call with `_meta["mcp/www_authenticate"]`. */
  challenge?: (typeof MOCK_AUTH_CHALLENGES)[number];
  /** 1 to 50. `name` is an RFC 6749 scope token; the consent page shows `description`. */
  scopes: { name: string; description: string; implies?: string[] }[];
  /**
   * Default `[]`. What a call to an unlisted tool needs (a listed tool's own
   * scopes replace them), what the challenge on connect asks for, and part
   * of what a run needs (`mockScopesNeeded`).
   */
  baseScopes?: string[];
  /** Keyed by a tool the mock lists. An unlisted tool needs the base scopes. */
  tools?: Record<string, MockAuthToolRule>;
  /** Default `[]`. Public tools that call the real server for anonymous callers. Capture never sets it. */
  anonymousLiveCalls?: string[];
  registration?: {
    /** Default true. */
    dynamic?: boolean;
    /** Default true. */
    clientIdMetadataDocuments?: boolean;
    /** A secret-bearing client's secret lives in the backend, never here. */
    preregistered?: {
      clientId: string;
      name?: string;
      /** Absolute `https`, or loopback `http`, with no fragment. */
      redirectUris: string[];
      /** Default `"none"`. */
      authMethod?: (typeof MOCK_AUTH_CLIENT_AUTH_METHODS)[number];
    }[];
  };
  /** 60 to 86400 seconds (default 3600); refresh tokens on by default, 1 to 90 days (default 30). */
  tokens?: {
    accessTokenSeconds?: number;
    refreshTokens?: boolean;
    refreshTokenDays?: number;
  };
  /** Default `[]`. Fault ids, from `faults.ts`. */
  faults?: string[];
  /** Written by capture: where each value came from, for the climb page and drift. */
  copiedFrom?: {
    serverId: string;
    capturedAt: number;
    sources: Record<string, (typeof MOCK_AUTH_SOURCES)[number]>;
    notMocked: (typeof MOCK_AUTH_NOT_MOCKED)[number][];
    snapshot?: unknown;
  };
}

type Filled<T> = { [K in keyof T]-?: Exclude<T[K], undefined> };
type Section = MockAuthSection;
type Client = NonNullable<
  NonNullable<Section["registration"]>["preregistered"]
>[number];

/** A mock's sign-in settings, every default filled in. */
export type MockAuthSettings = Filled<
  Omit<Section, "scopes" | "registration" | "tokens" | "copiedFrom">
> & {
  scopes: Filled<Section["scopes"][number]>[];
  registration: Filled<
    Omit<NonNullable<Section["registration"]>, "preregistered">
  > & {
    preregistered: (Client & Pick<Filled<Client>, "authMethod">)[];
  };
  tokens: Filled<NonNullable<Section["tokens"]>>;
  copiedFrom?: Section["copiedFrom"];
};

/**
 * The sign-in settings of a parsed definition, or undefined when it has no
 * `auth` section: the mock asks for no sign-in.
 */
export function readMockAuth(
  definition: unknown
): MockAuthSettings | undefined {
  const auth = (definition as { auth?: unknown } | null | undefined)?.auth;
  if (typeof auth !== "object" || auth === null) return undefined;
  const a = auth as Section;
  const reg = a.registration ?? {};
  const tokens = a.tokens ?? {};
  return {
    ask: a.ask ?? "on-connect",
    challenge: a.challenge ?? "http",
    scopes: a.scopes.map((s) => ({ ...s, implies: s.implies ?? [] })),
    baseScopes: a.baseScopes ?? [],
    tools: a.tools ?? {},
    anonymousLiveCalls: a.anonymousLiveCalls ?? [],
    registration: {
      dynamic: reg.dynamic ?? true,
      clientIdMetadataDocuments: reg.clientIdMetadataDocuments ?? true,
      preregistered: (reg.preregistered ?? []).map((client) => ({
        ...client,
        authMethod: client.authMethod ?? "none",
      })),
    },
    tokens: {
      accessTokenSeconds:
        tokens.accessTokenSeconds ?? MOCK_AUTH_LIMITS.defaultAccessTokenSeconds,
      refreshTokens: tokens.refreshTokens ?? true,
      refreshTokenDays:
        tokens.refreshTokenDays ?? MOCK_AUTH_LIMITS.defaultRefreshTokenDays,
    },
    faults: a.faults ?? [],
    ...(a.copiedFrom && { copiedFrom: a.copiedFrom }),
  };
}

/** The granted scopes plus everything they imply, transitively. Undeclared names are kept. */
export function expandMockScopes(
  settings: MockAuthSettings,
  granted: readonly string[]
): string[] {
  const implies = new Map(settings.scopes.map((s) => [s.name, s.implies]));
  const out = new Set<string>();
  const queue = [...granted];
  for (let scope = queue.pop(); scope !== undefined; scope = queue.pop()) {
    if (out.has(scope)) continue;
    out.add(scope);
    queue.push(...(implies.get(scope) ?? []));
  }
  return [...out];
}

/** What a call to `tool` needs: `"public"`, its listed scopes, or else the base scopes. */
export function mockToolRule(
  settings: MockAuthSettings,
  tool: string
): MockAuthToolRule {
  const own = Object.prototype.hasOwnProperty.call(settings.tools, tool);
  return own ? (settings.tools[tool] as MockAuthToolRule) : settings.baseScopes;
}

/** The scopes that spare every call the version allows a step-up: the base scopes and every non-public tool's. */
export function mockScopesNeeded(settings: MockAuthSettings): string[] {
  const rules = Object.values(settings.tools).filter(
    (rule) => rule !== "public"
  );
  return [...new Set([...settings.baseScopes, ...rules.flat()])];
}

/** The scopes in `needed` that `granted`, expanded by `implies`, does not cover. */
export function missingMockScopes(
  settings: MockAuthSettings,
  needed: readonly string[],
  granted: readonly string[]
): string[] {
  const covered = new Set(expandMockScopes(settings, granted));
  return needed.filter((scope) => !covered.has(scope));
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  const entries = Object.entries(value).filter(
    ([, item]) => item !== undefined
  );
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
}

/**
 * A stable text of how a mock asks for sign-in: its settings without
 * `copiedFrom`, or `"none"`. Two versions ask the same way when their keys match.
 */
export function mockAuthSettingsKey(
  settings: MockAuthSettings | undefined
): string {
  if (!settings) return "none";
  const { copiedFrom: _copiedFrom, ...effective } = settings;
  return canonical(effective);
}
