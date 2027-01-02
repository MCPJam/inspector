import type { PlatformApiClientOptions } from "@mcpjam/sdk/platform";

/** Pass one bit to the configured Platform API. Following a redirect could
 * send it to a different origin, and no Platform API call requires one. */
export function platformPrivacyOptions(
  optedOut?: boolean
): Pick<PlatformApiClientOptions, "extraHeaders" | "fetch"> {
  if (!optedOut) return {};
  return {
    extraHeaders: { DNT: "1" },
    fetch: (input, init) => fetch(input, { ...init, redirect: "manual" }),
  };
}
