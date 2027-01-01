import { PlatformApiClient } from "@mcpjam/sdk/platform";
import { authFetch } from "@/lib/session-token";

/** `authFetch`, with the caller's own `Authorization` header left out. */
export const evalReadFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.delete("authorization");
  return authFetch(input as Parameters<typeof authFetch>[0], {
    ...init,
    headers,
  });
};

/** The platform client for the browser's own eval reads. */
export function evalReadClient(): PlatformApiClient {
  return new PlatformApiClient({
    baseUrl: "/api/v1",
    // Empty on purpose: `evalReadFetch` strips it and `authFetch` supplies the
    // real one, so the bearer has exactly one owner.
    getAuth: () => "",
    fetch: evalReadFetch,
  });
}

/**
 * A deployment that predates the route, as opposed to a resource that is not
 * there.
 *
 * `FEATURE_NOT_SUPPORTED` and `501` are the two ways an API says "this build
 * does not serve that"; `405` is the same answer from a router that knows the
 * path shape but not this method.
 */
export function isRouteUnavailable(
  status: number,
  code: string,
  codeSource?: "envelope" | "status",
): boolean {
  return (
    code === "FEATURE_NOT_SUPPORTED" ||
    code === "NOT_IMPLEMENTED" ||
    status === 501 ||
    status === 405 ||
    // A 404 the server did not put a code on. An API that means "no such
    // resource" answers `{ code: "NOT_FOUND" }`; a deployment that never shipped
    // this function answers a bare 404 from its router. `STATUS_FALLBACK_CODES`
    // maps both to `NOT_FOUND`, so only `codeSource` separates them. Getting it
    // wrong renders an undeployed route as "this run was never measured".
    (status === 404 && codeSource === "status")
  );
}
