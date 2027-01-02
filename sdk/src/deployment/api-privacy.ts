import { MCPJAM_CLOUD_BASE_URL } from "./address.js";

export function isHostedApi(raw: string): boolean {
  if (!URL.canParse(raw)) return false;
  const url = new URL(raw);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    (url.origin === MCPJAM_CLOUD_BASE_URL ||
      url.origin === "https://staging.mcpjam.com") &&
    (url.pathname === "/api/v1" || url.pathname.startsWith("/api/v1/"))
  );
}

export function environmentOptsOut(
  env: Record<string, string | undefined>
): boolean {
  return [env.DO_NOT_TRACK, env.MCPJAM_TELEMETRY_DISABLED].some(
    (value) => value === "1" || value === "true"
  );
}
