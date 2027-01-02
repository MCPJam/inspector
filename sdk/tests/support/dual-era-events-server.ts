import { randomBytes, timingSafeEqual } from "node:crypto";
import { FixtureEventsHub } from "./dual-era-events.js";
import { parseFixtureSwitches } from "./dual-era-events-switches.js";
import { createFixtureHandler } from "./dual-era-fixture.js";

/** The exercise can follow one redirect, but never outside the test receiver. */
export function receiverFetch(
  receiver: URL | "local" | undefined,
  send: typeof fetch = fetch
): typeof fetch {
  const allowed = (url: URL) => {
    if (url.protocol !== "https:" || url.username || url.password) return false;
    if (!receiver) return false;
    if (receiver === "local")
      return ["127.0.0.1", "localhost"].includes(url.hostname);
    return (
      url.origin === receiver.origin &&
      url.pathname.startsWith(receiver.pathname)
    );
  };
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!allowed(url)) throw new Error("Expected the QA receiver");
    const options = { ...init, redirect: "manual" as const };
    const response = await send(url, options);
    const location = response.headers.get("location");
    if (
      init?.redirect !== "follow" ||
      !location ||
      ![302, 307].includes(response.status)
    ) {
      return response;
    }
    const target = new URL(location, url);
    if (!allowed(target))
      throw new Error("Expected a redirect within the QA receiver");
    return send(
      target,
      response.status === 302
        ? {
            method: "GET",
            redirect: "manual",
            signal: options.signal,
          }
        : options
    );
  };
}

// events-8 reconnects without headers. Grant a short-lived capability for only
// this case's discovery and subscription methods. Never expose admin routes.
const PROBE_METHODS = new Set([
  "initialize",
  "notifications/initialized",
  "server/discover",
  "events/list",
  "events/subscribe",
  "events/unsubscribe",
]);

async function isProbeRequest(request: Request) {
  if (request.method !== "POST") return false;
  const body: unknown = await request
    .clone()
    .json()
    .catch(() => null);
  return (
    typeof body === "object" &&
    body !== null &&
    "method" in body &&
    typeof body.method === "string" &&
    PROBE_METHODS.has(body.method)
  );
}

function authorized(request: Request, token: string) {
  const expected = Buffer.from(`Bearer ${token}`);
  const value = Buffer.from(request.headers.get("authorization") ?? "");
  return value.length === expected.length && timingSafeEqual(value, expected);
}

export function createEventsQaServer(
  deliveryFetch: typeof fetch,
  hosted?: { token?: string }
) {
  const hub = new FixtureEventsHub({ deliveryFetch });
  const fixture = createFixtureHandler({ events: hub });
  const probes = new Map<string, { path: string; until: number }>();
  return {
    close: () => hub.close(),
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const signedIn =
        !hosted || (hosted.token && authorized(request, hosted.token));
      if (!signedIn && !url.pathname.startsWith("/probe/")) {
        return new Response(null, { status: 401 });
      }
      const parsed = parseFixtureSwitches(request.url);
      if ("error" in parsed)
        return Response.json({ error: parsed.error }, { status: 400 });
      const { key, switches } = parsed;
      const probe = probes.get(key);
      const isProbe =
        probe && url.pathname === probe.path && Date.now() < probe.until;
      if (!signedIn && !(isProbe && (await isProbeRequest(request)))) {
        return new Response(null, { status: 401 });
      }
      if (url.pathname === "/mcp" || isProbe) return fixture.fetch(request);
      if (request.method === "GET" && url.pathname === "/state") {
        return Response.json(hub.for(key, switches).snapshot(), {
          headers: { "cache-control": "no-store" },
        });
      }
      if (request.method === "POST") {
        if (url.pathname === "/reset") {
          probes.delete(key);
          hub.reset(key);
          return new Response(null, { status: 204 });
        }
        if (url.pathname === "/probe") {
          const path = `/probe/${randomBytes(24).toString("base64url")}`;
          probes.set(key, { path, until: Date.now() + 90_000 });
          return Response.json(
            { path },
            { headers: { "cache-control": "no-store" } }
          );
        }
        if (url.pathname === "/emit") {
          const state = hub.for(key, switches);
          state.controls.record("post");
          return Response.json(state.emit());
        }
      }
      return new Response(null, { status: 404 });
    },
  };
}
