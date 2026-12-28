/**
 * A web client on a local Inspector. The browser is Playwright on this
 * machine, on a persistent profile the person signed in to by hand. Each
 * server is reached through a capability connector in this process's local
 * registry (the forwarding endpoint reads the same one). The vendor's app
 * dials them through the person's HTTPS tunnel.
 *
 * There is no backend here: no saved profiles, no durable turn gate and no
 * account status. The profile on disk is the account.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import type { HttpServerConfig, MCPClientManager, MCPServerConfig } from "@mcpjam/sdk";
import type { Page } from "playwright";
import {
  WEB_CLIENT_DISPLAY_NAMES,
  webClientVendorForRuntime,
  type WebClientVendor,
} from "@/shared/web-clients";
import { logger } from "../../utils/logger.js";
import { mockTransportOf } from "../../utils/mock-servers.js";
import { isOutsideRepository } from "../../utils/outside-repository.js";
import { createMemorySendJournal } from "../../utils/harness/real-ui/drive-turn.js";
import { RealUiError } from "../../utils/harness/real-ui/page-module.js";
import { createPlaywrightDriver } from "../../utils/harness/real-ui/playwright-driver.js";
import { isSharedProxyConnection } from "../../utils/shared-sign-in-proxy.js";
import { launchTurnBrowser } from "./local-browser-launch.js";
import { localWebConnectors, type LocalConnectorRegistry } from "./local-connectors.js";
import { localTurnGate, type LocalTurnGate } from "./local-turn-gate.js";
import {
  createWebClientsRelay,
  webClientsRelay,
  WebClientsRelayReplacedError,
  type WebClientsRelay,
} from "./public-origin.js";
import { pause } from "./run-web-client-turn.js";
import type {
  WebClientEnvironment,
  WebClientEnvironmentFactory,
} from "./web-client-environment.js";

/** Where this machine keeps a vendor's signed-in profile, outside this repository. */
export function localWebClientProfileDir(
  vendor: WebClientVendor,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const root = env.MCPJAM_WEB_CLIENTS_PROFILE_DIR?.trim() || join(homedir(), ".mcpjam", "web-clients");
  const profileDir = join(root, `${vendor}-profile`);
  // The profile holds a signed-in session, which a commit must never pick up.
  if (!isOutsideRepository(profileDir)) {
    throw new Error(
      `The ${WEB_CLIENT_DISPLAY_NAMES[vendor]} browser profile is inside this Inspector's repository, where a commit could pick up your sign-in. Set MCPJAM_WEB_CLIENTS_PROFILE_DIR to a folder outside the repository, restart the Inspector, then run again.`,
    );
  }
  return profileDir;
}

export type LaunchLocalBrowser = (
  profileDir: string,
  options: { headless: boolean },
) => Promise<{ page: Page; close(): Promise<void> }>;

/**
 * Profiles a turn, a sign-in check or a sign-in window in this process has
 * open: one browser per profile at a time.
 */
const openProfiles = new Set<string>();

/** Takes the profile for this process's caller; false when it is already open here. */
export function claimLocalProfile(profileDir: string): boolean {
  if (openProfiles.has(profileDir)) return false;
  openProfiles.add(profileDir);
  return true;
}

export function isLocalProfileOpen(profileDir: string): boolean {
  return openProfiles.has(profileDir);
}

export function releaseLocalProfile(profileDir: string): void {
  openProfiles.delete(profileDir);
}
/**
 * How long a caller that brings no deadline of its own waits for another
 * turn's browser on the same profile: compared runs and panes take turns. A
 * turn brings one, shared with its wait for a busy connector.
 */
const PROFILE_WAIT_MS = 10 * 60_000;
const PROFILE_POLL_MS = 1_000;
/**
 * Chromium refusing a profile another process has open, such as another
 * Inspector's turn or the tracer's sign-in window. Playwright's launch error
 * quotes Chromium's log line for it (`profileInUseError` in its
 * `chromium.ts`), and its call log carries Chromium's profile-in-use exit
 * code when the browser exited first.
 */
const PROFILE_IN_USE =
  /Failed to create a ProcessSingleton for your profile directory|Opening in existing browser session|exitCode=21\b/;
/** Connectors this process registered, so later turns reuse the vendor's saved one. */
const connectorsByUpstream = new Map<string, string>();

/** The server's URL and headers as this Inspector connects to it. */
async function upstreamOf(
  serverId: string,
  config: MCPServerConfig | undefined,
): Promise<{ url: string; headers: Record<string, string> }> {
  if (!config || !("url" in config) || !config.url) {
    throw new Error(
      `${serverId} isn't a server with a URL, so the vendor's app can't reach it. Connect it over HTTP, then run again.`,
    );
  }
  // A mock has no address the vendor's app could reach; this Inspector serves
  // it in process, and the forwarder would dial the placeholder instead.
  if (mockTransportOf(config)) {
    throw new Error(
      `${serverId} is a mock server, which only MCPJam can reach, so the vendor's app can't use it. Run it from Playground, or point the vendor's app at the server the mock is based on.`,
    );
  }
  // The proxy takes this person's MCPJam sign-in, which the vendor's app must
  // never hold.
  if (isSharedProxyConnection(config)) {
    throw new Error(
      `${serverId} uses the project's shared sign-in, which MCPJam doesn't give to a vendor's app on this computer. Run it from the hosted MCPJam app instead.`,
    );
  }
  const headers: Record<string, string> = {};
  new Headers(config.requestInit?.headers).forEach((value, name) => {
    headers[name] = value;
  });
  const token = await bearerOf(serverId, config);
  if (token && !headers.authorization) headers.authorization = `Bearer ${token}`;
  return { url: String(config.url), headers };
}

/** The token this Inspector currently sends the server, however it holds it. */
async function bearerOf(
  serverId: string,
  config: HttpServerConfig,
): Promise<string | undefined> {
  // The client manager exchanges a refresh token inside its own connection
  // and keeps the access token there. Exchanging it again here would spend a
  // single-use refresh token under that connection, so the server is refused
  // rather than forwarded without its credential.
  if (config.refreshToken?.trim()) {
    throw new Error(
      `${serverId} signs in with a refresh token, so the vendor's app can't use its sign-in. Connect it with an access token, then run again.`,
    );
  }
  if (config.accessToken) return config.accessToken;
  const provider = config.authProvider;
  if (!provider) return undefined;
  if ("token" in provider) return provider.token();
  return (await provider.tokens())?.access_token;
}

export function createLocalWebClientEnvironment(deps: {
  vendor: WebClientVendor;
  publicBaseUrl: string;
  servers?: Pick<MCPClientManager, "getServerConfig">;
  profileDir: string;
  headless: boolean;
  registry?: LocalConnectorRegistry;
  launch?: LaunchLocalBrowser;
  /** The member whose flag let the turn run; the connectors answer to it. */
  flagSubject?: string;
  profileWaitMs?: number;
  profilePollMs?: number;
}): WebClientEnvironment {
  const registry = deps.registry ?? localWebConnectors;
  const name = WEB_CLIENT_DISPLAY_NAMES[deps.vendor];
  return {
    publicBaseUrl: deps.publicBaseUrl,
    journal: createMemorySendJournal(),

    async resolveAccount() {
      return { webAccountId: `local:${deps.vendor}` };
    },

    async ensureConnector({ serverId }) {
      const upstream = await upstreamOf(serverId, deps.servers?.getServerConfig(serverId));
      // Not keyed on the headers: a refreshed token updates the connector the
      // vendor's app saved, rather than adding one while the old one keeps
      // forwarding with the old token.
      const key = JSON.stringify([deps.vendor, serverId, upstream.url, deps.flagSubject ?? null]);
      const kept = connectorsByUpstream.get(key);
      if (kept && registry.setHeaders(kept, upstream.headers))
        return { connectorId: kept, auth: "capability" };
      const { connectorId } = registry.register(
        { upstreamUrl: upstream.url, headers: upstream.headers, serverId },
        deps.flagSubject,
      );
      connectorsByUpstream.set(key, connectorId);
      return { connectorId, auth: "capability" };
    },

    async openBrowser({ sites, signal, waitUntil }) {
      const deadline =
        waitUntil ?? Date.now() + (deps.profileWaitMs ?? PROFILE_WAIT_MS);
      const poll = deps.profilePollMs ?? PROFILE_POLL_MS;
      for (let waited = false; ; waited = true) {
        // A stopped run launches nothing, even once the profile frees.
        signal?.throwIfAborted();
        const expired = Date.now() >= deadline;
        // A profile free at the first look is taken whatever the budget; one
        // that frees while the turn waits, only within it.
        if (!openProfiles.has(deps.profileDir) && !(waited && expired)) break;
        if (expired) {
          throw new RealUiError({
            kind: "turn_running",
            step: "connector",
            message: `Another turn is using this machine's ${name} browser.`,
          });
        }
        // A pause never runs past the deadline.
        await pause(Math.min(poll, Math.max(0, deadline - Date.now())), signal);
      }
      openProfiles.add(deps.profileDir);
      let launched: Awaited<ReturnType<LaunchLocalBrowser>> | undefined;
      try {
        const browser = await (deps.launch ?? launchTurnBrowser)(deps.profileDir, { headless: deps.headless });
        launched = browser;
        return {
          driver: await createPlaywrightDriver(browser.page, { sites }),
          async close() {
            try {
              await browser.close();
            } finally {
              openProfiles.delete(deps.profileDir);
            }
          },
        };
      } catch (error) {
        // A browser that launched but couldn't be driven still has the profile
        // open, so it closes before another turn may open the profile.
        await launched?.close().catch((closeError: unknown) => {
          logger.warn("[web-clients] a local browser that failed to start did not close", {
            error: closeError instanceof Error ? closeError.message : String(closeError),
          });
        });
        openProfiles.delete(deps.profileDir);
        if (
          !launched &&
          error instanceof Error &&
          PROFILE_IN_USE.test(error.message)
        ) {
          throw new RealUiError({
            kind: "turn_running",
            step: "connector",
            message: `Another Inspector or a sign-in window has this machine's ${name} browser open.`,
          });
        }
        throw error;
      }
    },
  };
}

/**
 * The local Inspector's per-turn environment, for a member with the flag on.
 * The vendor's app reaches the connectors only over public HTTPS: the
 * configured address, else MCPJam's relay, which the turn opens with the
 * member's bearer when it isn't up yet. A turn with neither stops before it
 * opens a browser.
 */
/** The address the vendor's app dials, or why this turn can't have one. */
async function publicAddressFor(
  relay: WebClientsRelay,
  bearer: string | undefined,
): Promise<string> {
  try {
    // Always HTTPS: the relay's, or a configured public HTTPS address.
    return await relay.ensureOrigin(bearer);
  } catch (error) {
    if (error instanceof WebClientsRelayReplacedError) throw error;
    logger.warn("[web-clients] the relay tunnel could not open", {
      error: error instanceof Error ? error.message : String(error),
    });
    throw new Error(
      "MCPJam couldn't connect this Inspector to its relay, so the vendor's app can't reach it. Check your internet connection, then send again.",
    );
  }
}

export function createLocalWebClientEnvironmentFactory(
  options: {
    env?: NodeJS.ProcessEnv;
    registry?: LocalConnectorRegistry;
    launch?: LaunchLocalBrowser;
    gate?: LocalTurnGate;
    relay?: WebClientsRelay;
  } = {},
): WebClientEnvironmentFactory {
  const env = options.env ?? process.env;
  // The forwarding endpoint reads the same relay, so connector URLs and the
  // address it answers on agree.
  const relay =
    options.relay ??
    (options.env ? createWebClientsRelay({ env: options.env }) : webClientsRelay);
  return async (turn) => {
    const vendor = webClientVendorForRuntime(turn.runtimeId);
    if (!vendor) throw new Error(`Not a web client runtime: ${turn.runtimeId}`);
    const flagSubject = await (options.gate ?? localTurnGate)(turn.bearer, vendor);
    const publicBaseUrl = await publicAddressFor(relay, turn.bearer);
    return createLocalWebClientEnvironment({
      vendor,
      publicBaseUrl,
      ...(turn.mcpClientManager ? { servers: turn.mcpClientManager } : {}),
      profileDir: localWebClientProfileDir(vendor, env),
      headless: env.MCPJAM_WEB_CLIENTS_HEADLESS?.trim() === "true",
      ...(flagSubject ? { flagSubject } : {}),
      ...(options.registry ? { registry: options.registry } : {}),
      ...(options.launch ? { launch: options.launch } : {}),
    });
  };
}
