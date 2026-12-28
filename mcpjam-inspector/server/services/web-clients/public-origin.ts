/**
 * The public HTTPS origin claude.ai and chatgpt.com use to reach this
 * Inspector's web client forwarding endpoint.
 *
 * A deployment that configures a public HTTPS one (`MCPJAM_INSPECTOR_PUBLIC_URL`
 * or `BASE_URL`) keeps it: hosted Inspectors and self-hosted setups with their
 * own tunnel. Anything else, such as the `http://localhost` `BASE_URL` the npm
 * launcher always sets, can't be dialed by the vendor's app, so a local
 * Inspector gets one from MCPJam's relay, under the `web-clients` tunnel scope,
 * with no setup from the member (the harness proxy decides the same way):
 *
 *   - the first caller that brings a member's bearer (a turn, or the pane's
 *     status check) opens the tunnel, so it is usually up before the first send;
 *   - a dropped socket reconnects inside the relay client;
 *   - an expired or revoked grant (close codes 4000 and 4002) is minted again
 *     with the most recent bearer, and else by the next caller that brings one;
 *   - a replaced tunnel (4001), or one revoked within a minute of opening,
 *     means another copy of this install holds the address, so it is reported
 *     rather than taken back.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { configuredInspectorPublicUrl } from "../../utils/inspector-public-url.js";
import { isPubliclyReachableUrl } from "../../utils/localhost-check.js";
import { logger } from "../../utils/logger.js";
import { CLOSE_CONTROL_PLANE, CLOSE_REPLACED } from "../relay-client.js";
import { ensureScopedTunnel } from "../ensure-server-tunnel.js";
import { tunnelManager } from "../tunnel-manager.js";

export type WebClientsRelayState =
  | "ready"
  | "connecting"
  | "unreachable"
  | "replaced";

const SCOPE = "web-clients";

/**
 * How long a tunnel serves before a revoked grant (4002) is minted again.
 * Every new grant for this install revokes the previous one at the edge with
 * 4002, not 4001, so a tunnel revoked sooner was taken by another copy of
 * this install. Minting again would revoke that copy's tunnel in turn, and
 * the two would trade the address for as long as both run.
 */
const TAKEN_BY_ANOTHER_COPY_MS = 60_000;

/** The configured origin, when the vendor's app can dial it. */
function configuredOrigin(env: NodeJS.ProcessEnv): string | undefined {
  const configured = configuredInspectorPublicUrl(env);
  if (!configured || !URL.canParse(configured)) return undefined;
  const url = new URL(configured);
  return url.protocol === "https:" && isPubliclyReachableUrl(configured)
    ? url.origin
    : undefined;
}

/**
 * Where this install's relay id lives: beside the vendor profiles, so a copy
 * of the project never carries it and two installs never share it.
 */
export function webClientsInstallIdPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const root =
    env.MCPJAM_WEB_CLIENTS_PROFILE_DIR?.trim() ||
    join(homedir(), ".mcpjam", "web-clients");
  return join(root, "relay-install-id");
}

function readOrCreateInstallId(path: string): string {
  try {
    const kept = readFileSync(path, "utf8").trim();
    if (/^[a-z0-9-]{8,64}$/.test(kept)) return kept;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const id = `install-${randomUUID()}`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${id}\n`, { mode: 0o600 });
  return id;
}

/** Another copy of this install holds the relay address. */
export class WebClientsRelayReplacedError extends Error {
  constructor() {
    super(
      "Another MCPJam Inspector on this computer is using Claude web and ChatGPT web. Close it, restart this Inspector, then send again.",
    );
    this.name = "WebClientsRelayReplacedError";
  }
}

export interface WebClientsRelay {
  /** The origin to put in connector URLs now, if there is one. */
  origin(): string | undefined;
  /** The origin, opening or reopening the relay tunnel when needed. */
  ensureOrigin(bearer: string | undefined): Promise<string>;
  state(): WebClientsRelayState;
}

export interface WebClientsRelayDeps {
  env?: NodeJS.ProcessEnv;
  installId?: () => string;
  ensureTunnel?: (
    installId: string,
    bearer: string | undefined,
    onEnded: (code: number) => void,
  ) => Promise<string>;
  isConnected?: (installId: string) => boolean;
  now?: () => number;
}

export function createWebClientsRelay(
  deps: WebClientsRelayDeps = {},
): WebClientsRelay {
  const env = deps.env ?? process.env;
  let installId: string | undefined;
  const install = () =>
    (installId ??= (
      deps.installId ?? (() => readOrCreateInstallId(webClientsInstallIdPath(env)))
    )());
  const ensureTunnel =
    deps.ensureTunnel ??
    ((id, bearer, onEnded) =>
      // The grant route reads an Authorization header; a bare token there is
      // taken for a Convex admin key and refused.
      ensureScopedTunnel(id, SCOPE, bearer && `Bearer ${bearer}`, {
        onEnded,
      }));
  const isConnected =
    deps.isConnected ?? ((id) => tunnelManager.isTunnelConnected(id, SCOPE));
  const now = deps.now ?? Date.now;

  let origin: string | undefined;
  let lastBearer: string | undefined;
  let replaced = false;
  let failed = false;
  let opening: Promise<string> | undefined;
  let openedAt = 0;

  function onEnded(code: number) {
    origin = undefined;
    if (
      code === CLOSE_REPLACED ||
      (code === CLOSE_CONTROL_PLANE &&
        now() - openedAt < TAKEN_BY_ANOTHER_COPY_MS)
    ) {
      replaced = true;
      logger.warn(
        "[web-clients] another MCPJam Inspector on this computer took the relay address",
      );
      return;
    }
    // Expired or revoked: mint again now if a bearer is at hand. A failure
    // here waits for the next caller, which brings a fresh bearer.
    if (lastBearer)
      void open(lastBearer).catch((error: unknown) => {
        logger.warn("[web-clients] reopening the relay tunnel failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  function open(bearer: string | undefined): Promise<string> {
    if (!opening) openedAt = now();
    opening ??= ensureTunnel(install(), bearer, onEnded)
      .then((url) => {
        origin = new URL(url).origin;
        failed = false;
        replaced = false;
        return origin;
      })
      .catch((error: unknown) => {
        failed = true;
        throw error;
      })
      .finally(() => {
        opening = undefined;
      });
    return opening;
  }

  return {
    origin() {
      return configuredOrigin(env) ?? origin;
    },
    async ensureOrigin(bearer) {
      const configured = configuredOrigin(env);
      if (configured) return configured;
      if (bearer) lastBearer = bearer;
      if (origin) return origin;
      // Taking the address back would end the other Inspector's tunnel,
      // which would then take it back from this one.
      if (replaced) throw new WebClientsRelayReplacedError();
      return open(bearer ?? lastBearer);
    },
    state() {
      if (configuredOrigin(env)) return "ready";
      if (replaced) return "replaced";
      if (origin) return isConnected(install()) ? "ready" : "connecting";
      if (opening) return "connecting";
      return failed ? "unreachable" : "connecting";
    },
  };
}

/** This process's relay for web clients. */
export const webClientsRelay = createWebClientsRelay();
