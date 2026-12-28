import { ConvexHttpClient } from "convex/browser";
import {
  MCPClientManager,
  type HttpServerConfig,
  type MCPClientManagerConfig,
  type MCPClientManagerOptions,
  type MCPServerReplayConfig,
} from "@mcpjam/sdk";
import { HOSTED_MODE, WEB_CALL_TIMEOUT_MS } from "../../config.js";
import {
  buildServerToolSnapshotDebug,
  exportConnectedServerToolSnapshotForEvalAuthoring,
  type ServerCatalogBytes,
} from "../../utils/export-helpers.js";
import { INSPECTOR_MCP_RETRY_POLICY } from "../../utils/mcp-retry-policy.js";
import { hostedMcpBaseFetch } from "../../utils/hosted-mcp-base-fetch.js";
import { backendFailureText } from "../../utils/backend-failure-text.js";
import { hostedCredentialDeliveryHeaders } from "../service-credential.js";

export type ReplayConfig = {
  runId: string;
  suiteId: string;
  servers: MCPServerReplayConfig[];
};

export async function captureToolSnapshotForEvalAuthoring(
  clientManager: MCPClientManager,
  serverIds: string[],
  options?: { logPrefix?: string; promptSectionMaxChars?: number },
) {
  // Collected DURING capture, because that is the only moment the assembled
  // catalog exists in full — the snapshot below drops and rewrites fields, so
  // measuring it afterwards answers a different question. Rides on
  // `toolSnapshotDebug`, which is `v.any()`, so this needs no schema change.
  const catalogBytes: ServerCatalogBytes[] = [];
  const toolSnapshot = await exportConnectedServerToolSnapshotForEvalAuthoring(
    clientManager,
    serverIds,
    {
      logPrefix: options?.logPrefix,
      catalogBytes,
    },
  );

  return {
    toolSnapshot,
    toolSnapshotDebug: buildServerToolSnapshotDebug(toolSnapshot, {
      maxChars: options?.promptSectionMaxChars,
      catalogBytes,
    }),
  };
}

export function createConvexClient(
  convexAuthToken: string,
  signal?: AbortSignal,
) {
  const convexUrl = process.env.CONVEX_URL;
  if (!convexUrl) {
    throw new Error("CONVEX_URL is not set");
  }

  const convexClient = new ConvexHttpClient(
    convexUrl,
    signal
      ? {
          fetch: (input, init) =>
            fetch(input, {
              ...init,
              signal: AbortSignal.any([
                signal,
                AbortSignal.timeout(WEB_CALL_TIMEOUT_MS),
                ...(init?.signal ? [init.signal] : []),
              ]),
            }),
        }
      : undefined,
  );
  convexClient.setAuth(convexAuthToken);
  return convexClient;
}

export function requireConvexHttpUrl() {
  const convexHttpUrl = process.env.CONVEX_HTTP_URL;
  if (!convexHttpUrl) {
    throw new Error("CONVEX_HTTP_URL is not set");
  }
  return convexHttpUrl;
}

export async function fetchReplayConfig(
  runId: string,
  userAuthToken: string,
): Promise<ReplayConfig | null> {
  const convexHttpUrl = requireConvexHttpUrl();

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, WEB_CALL_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(
      `${convexHttpUrl}/v1/evals/runs/replay-config`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userAuthToken}`,
          // The replay connects from this process; its tokens stay here.
          ...hostedCredentialDeliveryHeaders(HOSTED_MODE),
        },
        body: JSON.stringify({ runId }),
        signal: controller.signal,
      },
    );
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    ) {
      throw new Error("Timed out fetching replay config");
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }

  const body = (await response.json()) as {
    ok?: boolean;
    error?: string;
    replayConfig?: ReplayConfig | null;
  };

  if (!response.ok || !body.ok) {
    throw new Error(
      backendFailureText({
        source: "evals-replay-config",
        status: response.status,
        detail: body.error,
        fallback: "Failed to fetch replay config",
      }),
    );
  }

  return body.replayConfig ?? null;
}

export async function storeReplayConfig(
  runId: string,
  serverReplayConfigs: MCPServerReplayConfig[],
  userAuthToken: string,
): Promise<void> {
  const convexHttpUrl = requireConvexHttpUrl();

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, WEB_CALL_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(
      `${convexHttpUrl}/v1/evals/runs/store-replay-config`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userAuthToken}`,
        },
        body: JSON.stringify({ runId, serverReplayConfigs }),
        signal: controller.signal,
      },
    );
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    ) {
      throw new Error("Timed out storing replay config");
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }

  const body = (await response.json()) as {
    ok?: boolean;
    error?: string;
  };

  if (!response.ok || !body.ok) {
    throw new Error(
      backendFailureText({
        source: "evals-replay-config",
        status: response.status,
        detail: body.error,
        fallback: "Failed to store replay config",
      }),
    );
  }
}

export function replayManagerServerEntries(
  replayConfig: ReplayConfig,
): Array<[string, HttpServerConfig]> {
  return replayConfig.servers.map((server) => {
    const config: HttpServerConfig = {
      url: server.url,
      timeout: WEB_CALL_TIMEOUT_MS,
      ...(server.preferSSE !== undefined
        ? { preferSSE: server.preferSSE }
        : {}),
      ...(server.accessToken ? { accessToken: server.accessToken } : {}),
      ...(server.refreshToken ? { refreshToken: server.refreshToken } : {}),
      ...(server.clientId ? { clientId: server.clientId } : {}),
      ...(server.clientSecret ? { clientSecret: server.clientSecret } : {}),
    };

    return [server.serverId, config] as const;
  });
}

export function buildReplayManager(replayConfig: ReplayConfig) {
  return buildEvalRunManager(Object.fromEntries(replayManagerServerEntries(replayConfig)));
}

export function buildEvalRunManager(
  servers: MCPClientManagerConfig,
  extensionRequestHandlers?: MCPClientManagerOptions["extensionRequestHandlers"],
) {
  return new MCPClientManager(
    servers,
    {
      defaultTimeout: WEB_CALL_TIMEOUT_MS,
      lazyConnect: true,
      extensionRequestHandlers,
      // Replay dials the server configs a caller stored, so this one is the
      // MJ-001 fix rather than uniformity: without it an eval replay was a
      // second unguarded route to the same egress.
      baseFetch: hostedMcpBaseFetch(),
      retryPolicy: INSPECTOR_MCP_RETRY_POLICY,
    },
  );
}

function isMcpAlreadyConnectedError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("already connected");
}

/**
 * Await MCP connections for all replay servers. The manager constructor starts
 * connects in the background; failed connects clear only live state while
 * preserving registered server inventory. Explicit connect ensures replay
 * runners see a stable connection or a clear connection error before making
 * follow-on SDK calls.
 */
export async function connectReplayManagerServers(
  manager: MCPClientManager,
  replayConfig: ReplayConfig,
): Promise<void> {
  const entries = replayManagerServerEntries(replayConfig);
  await Promise.all(
    entries.map(async ([serverId, config]) => {
      try {
        await manager.connectToServer(serverId, config);
      } catch (error) {
        if (isMcpAlreadyConnectedError(error)) {
          return;
        }
        throw error;
      }
    }),
  );
}
