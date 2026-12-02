/**
 * The HTTP status of each response, tied to the JSON-RPC method of the request
 * it answered. The decoded error a probe sees has no status, and 2026-07-28
 * basic/index.mdx:393 grades it: a `-32021` "On HTTP, the response status
 * MUST be `400 Bad Request`".
 */
export class TaskResponseStatuses {
  private readonly listeners = new Set<(method: string, status: number) => void>();

  readonly observe = (init: RequestInit | undefined, status: number) => {
    if (!this.listeners.size) return;
    const method = methodOf(init?.body);
    if (method === undefined) return;
    for (const listener of this.listeners) listener(method, status);
  };

  /**
   * Run `fn` and report the status of the last `method` response it caused,
   * whether `fn` resolved or threw. `httpStatus` is absent when no HTTP
   * response was seen (stdio, or a request that never left).
   */
  async capture<T>(
    method: string,
    fn: () => Promise<T>
  ): Promise<
    ({ result: T } | { error: unknown }) & { httpStatus?: number }
  > {
    let httpStatus: number | undefined;
    const listener = (seen: string, status: number) => {
      if (seen === method) httpStatus = status;
    };
    this.listeners.add(listener);
    const withStatus = <O extends object>(outcome: O) =>
      httpStatus === undefined ? outcome : { ...outcome, httpStatus };
    try {
      return withStatus({ result: await fn() });
    } catch (error) {
      return withStatus({ error });
    } finally {
      this.listeners.delete(listener);
    }
  }
}

function methodOf(body: RequestInit["body"] | undefined): string | undefined {
  if (typeof body !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(body);
    const method =
      parsed !== null && typeof parsed === "object"
        ? (parsed as { method?: unknown }).method
        : undefined;
    return typeof method === "string" ? method : undefined;
  } catch {
    return undefined;
  }
}
