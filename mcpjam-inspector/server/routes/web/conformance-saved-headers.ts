import type { ClientSafeAuthorizeResponse } from "./auth.js";
import { fetchRuntimeServerSecrets } from "../../utils/server-secrets.js";
import type { CredentialHeaderBinding } from "../../utils/credential-header-binding.js";

export type SavedHeaderRevealScope = {
  bearerToken: string;
  projectId: string;
  serverId: string;
  accessScope?: "project_member" | "chat_v2";
  scenarioId?: string;
  accessVersion?: number;
};

export type SavedConformanceHeaders = {
  headers: Record<string, string>;
  binding?: CredentialHeaderBinding;
};

function hasStringValue(headers: Record<string, string> | undefined): boolean {
  return Object.values(headers ?? {}).some(
    (value) => typeof value === "string",
  );
}

/**
 * The stored headers a hosted conformance run sends, held to the origins the
 * backend bound them to. Authorize leaves vaulted values out (`hasHeaders`
 * with nothing inline), so they are revealed for the URL the run dials, the
 * same reveal a hosted connect makes.
 */
export async function savedHeadersForConformance(
  auth: ClientSafeAuthorizeResponse,
  scope: SavedHeaderRevealScope,
): Promise<SavedConformanceHeaders> {
  const inline = auth.serverConfig.headers ?? undefined;
  // Inline headers were never vaulted and carry no bound origins; send them
  // as before.
  if (auth.serverConfig.hasHeaders !== true || hasStringValue(inline)) {
    return { headers: { ...(inline ?? {}) } };
  }
  const revealed = await fetchRuntimeServerSecrets({
    ...scope,
    expectedTargetUrl: auth.serverConfig.url,
  });
  if (!revealed.headers) return { headers: {} };
  return {
    headers: { ...revealed.headers },
    binding: {
      headerNames:
        revealed.credentialHeaderNames ?? Object.keys(revealed.headers),
      boundOrigins: revealed.boundOrigins,
    },
  };
}

/**
 * Drop a saved `Authorization` in any case, so the user's login can replace it
 * without the two being joined or the login held to the old header's origins.
 */
export function withoutSavedAuthorization(
  saved: SavedConformanceHeaders,
): SavedConformanceHeaders {
  const isAuthorization = (name: string) =>
    name.toLowerCase() === "authorization";
  const headers = Object.fromEntries(
    Object.entries(saved.headers).filter(([name]) => !isAuthorization(name)),
  );
  if (!saved.binding) return { headers };
  return {
    headers,
    binding: {
      ...saved.binding,
      headerNames: saved.binding.headerNames.filter(
        (name) => !isAuthorization(name),
      ),
    },
  };
}
