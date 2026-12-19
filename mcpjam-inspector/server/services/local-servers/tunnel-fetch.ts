/**
 * The fetch a connection to a member's local server goes through (EFTW-139).
 * Convex authorize hands the owner's connection the tunnel's key; this
 * wrapper presents it on every request and nowhere else, so no stored url
 * (server rows, replay configs, readiness rows, logs) ever holds it. It also
 * turns the relay's own refusals, and the CLI bridge's, into errors that say
 * what happened on the member's machine instead of "reconnect the server".
 */

export const LOCAL_TUNNEL_KEY_HEADER = "x-mcpjam-tunnel-key";
/** Set by the relay on every response it writes itself. */
const RELAY_MARKER_HEADER = "x-mcpjam-relay";
/** Set by the CLI's local bridge when nothing answered at the target. */
const BRIDGE_MARKER_HEADER = "x-mcpjam-local-bridge";

export type LocalTunnelEntry = {
  key: string;
  targetKind: "url" | "stdio";
  name: string;
};

export type LocalTunnelFailure =
  | "machine_disconnected"
  | "tunnel_busy"
  | "target_unreachable"
  | "key_refused";

export class LocalTunnelError extends Error {
  readonly failure: LocalTunnelFailure;
  constructor(failure: LocalTunnelFailure, message: string) {
    super(message);
    this.name = "LocalTunnelError";
    this.failure = failure;
  }
}

/**
 * Where a server's config keeps the last refusal its connection met. The
 * MCP transport rethrows a fetch error in its own words, and by the time a
 * setup error is written only its text is left, so the refusal is kept here
 * and read back through `localTunnelFailureIn`.
 */
const LAST_FAILURE = Symbol("mcpjam.localTunnelFailure");
type FailureHolder = { failure?: LocalTunnelError };

/** The last refusal a local server's connection met, if its config has one. */
export function localTunnelFailureIn(config: unknown): LocalTunnelError | undefined {
  if (!config || typeof config !== "object") return undefined;
  return (config as { [LAST_FAILURE]?: FailureHolder })[LAST_FAILURE]?.failure;
}

/** The named failure in an error or any of its causes. */
export function localTunnelFailureOf(error: unknown): LocalTunnelError | null {
  for (let current = error, depth = 0; current && depth < 6; depth++) {
    if (current instanceof LocalTunnelError) return current;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * Header unless `MCPJAM_TUNNEL_SECRET_TRANSPORT=query`, an explicit opt-in
 * for a relay that predates the header (QA against an older relay, or a
 * relay rollback). Query mode puts the key in the request address.
 */
export function localTunnelKeyTransport(
  env: NodeJS.ProcessEnv = process.env,
): "header" | "query" {
  return env.MCPJAM_TUNNEL_SECRET_TRANSPORT?.trim() === "query"
    ? "query"
    : "header";
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

async function failureFor(
  response: Response,
  entry: LocalTunnelEntry,
): Promise<LocalTunnelError | null> {
  const fromRelay = response.headers.get(RELAY_MARKER_HEADER) === "1";
  const fromBridge = response.headers.get(BRIDGE_MARKER_HEADER) === "1";
  // An older relay writes no marker; its offline answer is the only one
  // whose shape no MCP server would send.
  if (!fromRelay && !fromBridge && response.status !== 503) return null;
  let error: string | undefined;
  let message: string | undefined;
  try {
    const body = (await response.clone().json()) as {
      error?: unknown;
      message?: unknown;
    };
    error = typeof body.error === "string" ? body.error : undefined;
    message = typeof body.message === "string" ? body.message : undefined;
  } catch {
    // Not a relay body: the server's own answer, passed through untouched.
    return null;
  }
  const name = entry.name;
  if (fromBridge || error === "local_target_unreachable") {
    return new LocalTunnelError(
      "target_unreachable",
      `MCPJam reached your machine, but nothing answered for "${name}" there${message ? ` (${message})` : ""}. Start your server, then run the command again.`,
    );
  }
  if (error === "tunnel_offline" || error === "tunnel_disconnected") {
    return new LocalTunnelError(
      "machine_disconnected",
      `"${name}" runs on your machine, and its connection to MCPJam dropped: the mcpjam command that shares it stopped or lost its network. Start it again and keep it running, then retry.`,
    );
  }
  if (error === "tunnel_busy") {
    return new LocalTunnelError(
      "tunnel_busy",
      `"${name}" got more requests than its tunnel takes at once, and this one waited its full turn. Try again, or run fewer iterations at a time.`,
    );
  }
  if (fromRelay && error === "unauthorized") {
    return new LocalTunnelError(
      "key_refused",
      `The tunnel to "${name}" was opened again since this run started, so its old key no longer works. Run the command again.`,
    );
  }
  return null;
}

/**
 * Wraps `fetchImpl` for one local server's connection: every request carries
 * the key, and a relay or bridge refusal throws a `LocalTunnelError`.
 */
export function withLocalTunnelKey(
  fetchImpl: typeof fetch,
  entry: LocalTunnelEntry,
  transport: "header" | "query" = localTunnelKeyTransport(),
  holder?: FailureHolder,
): typeof fetch {
  return async (input, init) => {
    let target: RequestInfo | URL = input;
    let requestInit: RequestInit | undefined = init;
    if (transport === "query") {
      const url = new URL(requestUrl(input));
      url.searchParams.set("k", entry.key);
      target = input instanceof Request ? new Request(url, input) : url;
    } else {
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      headers.set(LOCAL_TUNNEL_KEY_HEADER, entry.key);
      requestInit = { ...init, headers };
    }
    const response = await fetchImpl(target, requestInit);
    const failure = await failureFor(response, entry);
    if (holder) holder.failure = failure ?? undefined;
    if (failure) throw failure;
    return response;
  };
}

/**
 * Points a server config's fetch at its local tunnel, and keeps the last
 * refusal on the config for the setup error to name. `transport` builds the
 * config's fetch around the tunnel's: the tunnel reads the relay's answers
 * raw, under any filter that blanks bodies a server shouldn't show.
 */
export function attachLocalTunnel<T extends { baseFetch?: typeof fetch }>(
  config: T,
  entry: LocalTunnelEntry,
  transport: (wrapRaw: (fetchFn: typeof fetch) => typeof fetch) => typeof fetch,
): T {
  const holder: FailureHolder = {};
  config.baseFetch = transport((raw) =>
    withLocalTunnelKey(raw, entry, localTunnelKeyTransport(), holder),
  );
  Object.assign(config, { [LAST_FAILURE]: holder });
  return config;
}
