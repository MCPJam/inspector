import { getRuntimePublicOrigin } from "./runtime-config";

export const MCPJAM_CLOUD_ORIGIN = "https://app.mcpjam.com";

export type DeploymentOrigin =
  | { kind: "cloud" }
  | { kind: "local" }
  | { kind: "self-hosted-https"; origin: string; apiUrl: string }
  | { kind: "self-hosted-http"; origin: string };

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "127.0.0.1" ||
    normalized.startsWith("127.") ||
    normalized === "::1" ||
    normalized === "0:0:0:0:0:0:0:1" ||
    normalized === "0.0.0.0"
  );
}

/**
 * Classifies the MCPJam deployment this app serves, used when generating
 * copyable SDK and CI/CD setup snippets.
 *
 * Prefers the server's explicit public origin (`publicOrigin` in runtime
 * config) when configured, falling back to `window.location.origin`.
 * MCPJam Cloud and loopback origins return `{ kind: "cloud" }` /
 * `{ kind: "local" }` so generated snippets keep their defaults.
 */
export function resolveDeploymentOrigin(options?: {
  publicOrigin?: string | null;
  windowOrigin?: string | null;
}): DeploymentOrigin {
  const configuredPublicOrigin =
    options?.publicOrigin !== undefined
      ? options.publicOrigin?.trim() || undefined
      : getRuntimePublicOrigin();
  const browserOrigin =
    options?.windowOrigin !== undefined
      ? options.windowOrigin?.trim() || undefined
      : typeof window !== "undefined"
        ? window.location.origin
        : undefined;
  const raw = configuredPublicOrigin ?? browserOrigin;

  if (!raw) {
    return { kind: "cloud" };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { kind: "cloud" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { kind: "cloud" };
  }

  if (isLoopbackHostname(parsed.hostname)) {
    return { kind: "local" };
  }

  if (parsed.origin === MCPJAM_CLOUD_ORIGIN) {
    return { kind: "cloud" };
  }

  if (parsed.protocol === "https:") {
    return {
      kind: "self-hosted-https",
      origin: parsed.origin,
      apiUrl: `${parsed.origin}/api/v1`,
    };
  }

  return {
    kind: "self-hosted-http",
    origin: parsed.origin,
  };
}

/**
 * Value for `MCPJAM_BASE_URL` in SDK setup snippets, or `undefined` when the
 * default (`https://app.mcpjam.com`) should be used.
 */
export function getSelfHostedBaseUrl(options?: {
  publicOrigin?: string | null;
  windowOrigin?: string | null;
}): string | undefined {
  const resolved = resolveDeploymentOrigin(options);
  if (
    resolved.kind === "self-hosted-https" ||
    resolved.kind === "self-hosted-http"
  ) {
    return resolved.origin;
  }
  return undefined;
}
