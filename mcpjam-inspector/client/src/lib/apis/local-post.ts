import { authFetch } from "@/lib/session-token";

/**
 * POST JSON to a local-Inspector (`!HOSTED_MODE`) route, returning the parsed
 * body and throwing the server's `error` message on a non-ok response. Shared
 * by the local-only API wrappers (conformance, widget-render, …) so the
 * fetch/error contract stays in one place.
 */
export async function localPost<T>(
  path: string,
  body: unknown,
  options?: {
    signal?: AbortSignal;
    authorization?: string | null;
    readStream?: (stream: ReadableStream<Uint8Array>) => Promise<T>;
  },
): Promise<T> {
  const response = await authFetch(path, {
    signal: options?.signal,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(options?.readStream ? { Accept: "text/event-stream" } : {}),
      ...(options?.authorization ? { Authorization: options.authorization } : {}),
    },
    body: JSON.stringify(body),
  });
  if (options?.readStream && response.ok && response.body &&
      response.headers.get("content-type")?.startsWith("text/event-stream")) {
    return options.readStream(response.body);
  }
  // Guard the parse: an upstream error that returns HTML (proxy 502, gateway
  // timeout page) would otherwise throw an opaque SyntaxError instead of the
  // crafted status message.
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(data?.error || `Request failed (${response.status})`);
  }
  return data as T;
}
