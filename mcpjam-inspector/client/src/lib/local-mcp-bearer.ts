import { HOSTED_MODE } from "@/lib/config";
import { currentSessionBearer } from "@/lib/apis/web/context";

/** The local app's requests to an MCP server it is already connected to. */
const LOCAL_MCP_PATHS =
  /^\/api\/mcp\/(?:tools|resources|resource-templates|prompts|tasks)(?:\/|$)/;

function isLocalMcpRequest(input: RequestInfo | URL): boolean {
  if (HOSTED_MODE || typeof window === "undefined") return false;
  const { origin } = window.location;
  const raw = input instanceof Request ? input.url : String(input);
  if (raw.startsWith("/")) return LOCAL_MCP_PATHS.test(raw.split("?")[0]);
  return (
    raw.startsWith(`${origin}/`) && LOCAL_MCP_PATHS.test(new URL(raw).pathname)
  );
}

/**
 * The signed-in person's bearer for such a request, null for any other. A
 * connection through the shared sign-in proxy sends it on, and the one it was
 * opened with lasts only minutes, so the local server keeps the newest it sees.
 */
export async function localMcpAuthorizationHeader(
  input: RequestInfo | URL,
): Promise<string | null> {
  if (!isLocalMcpRequest(input)) return null;
  try {
    const token = await currentSessionBearer();
    return token ? `Bearer ${token}` : null;
  } catch {
    // Every other connection works signed out or offline, so the request goes
    // out without a bearer. A proxied one answers that the sign-in expired.
    return null;
  }
}
