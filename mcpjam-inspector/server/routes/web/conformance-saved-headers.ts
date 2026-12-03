import type { ClientSafeAuthorizeResponse } from "./auth.js";
import { fetchRuntimeServerSecrets } from "../../utils/server-secrets.js";
import {
  bindingForAuthorizedHeaders,
  type CredentialHeaderBinding,
} from "../../utils/credential-header-binding.js";

export type SavedHeaderRevealScope = {
  bearerToken: string;
  projectId: string;
  serverId: string;
  accessScope?: "project_member" | "chat_v2";
  scenarioId?: string;
  accessVersion?: number;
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
): Promise<{
  headers: Record<string, string>;
  binding?: CredentialHeaderBinding;
}> {
  const inline = auth.serverConfig.headers ?? undefined;
  if (auth.serverConfig.hasHeaders !== true || hasStringValue(inline)) {
    const binding = bindingForAuthorizedHeaders(auth.serverConfig);
    return { headers: { ...(inline ?? {}) }, ...(binding ? { binding } : {}) };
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
