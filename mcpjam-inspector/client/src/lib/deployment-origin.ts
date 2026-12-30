import { HOSTED_MODE } from "./config";
import { DEFAULT_HOSTED_APP_URL } from "./hosted-only";
import { getRuntimePublicOrigin } from "./runtime-config";

export type DeploymentOrigin =
  | { kind: "cloud" }
  | { kind: "local" }
  | { kind: "self-hosted-https"; origin: string; apiUrl: string }
  | { kind: "self-hosted-http"; origin: string };

function isLoopbackIpv4(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4 || parts[0] !== "127") return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const value = Number(part);
    return value >= 0 && value <= 255;
  });
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    isLoopbackIpv4(normalized) ||
    normalized === "::1" ||
    normalized === "0.0.0.0"
  );
}

/**
 * Classifies where this Inspector is deployed for generated SDK and CI/CD
 * setup snippets.
 *
 * Non-hosted OSS installs (npx, local Docker, desktop) do not hold a backend
 * service credential and cannot authenticate `sk_` keys on `/api/v1`, so they
 * always return `{ kind: "local" }` even when reached at a LAN or public host.
 *
 * Hosted installs prefer the server's explicit `publicOrigin` runtime config
 * when configured, falling back to `window.location.origin`. MCPJam Cloud and
 * loopback origins return `{ kind: "cloud" }` / `{ kind: "local" }` so
 * generated snippets keep their defaults.
 */
export function resolveDeploymentOrigin(options?: {
  publicOrigin?: string | null;
  windowOrigin?: string | null;
  hostedMode?: boolean;
}): DeploymentOrigin {
  const hostedMode = options?.hostedMode ?? HOSTED_MODE;
  if (!hostedMode) {
    return { kind: "local" };
  }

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

  if (parsed.origin === DEFAULT_HOSTED_APP_URL) {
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
 * deployment is MCPJam Cloud or local/non-hosted so snippets omit it.
 */
export function getSelfHostedBaseUrl(options?: {
  publicOrigin?: string | null;
  windowOrigin?: string | null;
  hostedMode?: boolean;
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
