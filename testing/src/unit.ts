export type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
};

/** A promise the test settles itself, to choose when a reply arrives. */
export function deferred<T = void>(): Deferred<T> {
  let resolve!: Deferred<T>["resolve"];
  let reject!: Deferred<T>["reject"];
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/** What a JSON API would answer. */
export function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

/** What a streaming API would answer: each event, then the `[DONE]` line. */
export function sseResponse(events: readonly unknown[]): Response {
  const lines = events.map((event) => `data: ${JSON.stringify(event)}\n\n`);
  return new Response(`${lines.join("")}data: [DONE]\n\n`, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

/** A fixture without its `__note`-style keys, which explain it to readers. */
export function stripAnnotations(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => stripAnnotations(item));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !key.startsWith("__"))
      .map(([key, item]) => [key, stripAnnotations(item)]),
  );
}
