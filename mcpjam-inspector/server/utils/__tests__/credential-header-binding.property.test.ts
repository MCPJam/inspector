/**
 * A header saved on a server goes only to the site it was saved for: the same
 * scheme, host and port, over any chain of redirects. Everything else about a
 * request follows the Fetch standard.
 */
import { expect, it } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import {
  bindCredentialHeaders,
  credentialOrigin,
} from "../credential-header-binding.js";

const PLACES = [
  // One origin in several spellings.
  { url: "https://api.co/a", origin: "api", bound: true },
  { url: "https://API.co./b?x=1", origin: "api", bound: true },
  { url: "https://api.co:443/c", origin: "api", bound: true },
  { url: "https://two.co/a", origin: "two", bound: true },
  // Near misses.
  { url: "http://api.co/a", origin: "plain", bound: false },
  { url: "https://api.co:8443/a", origin: "port", bound: false },
  { url: "https://api.co.evil.co/a", origin: "evil", bound: false },
  { url: "https://x.api.co/a", origin: "sub", bound: false },
];
/** Another server's credentials, and what describes a body. */
const OTHERS = ["authorization", "proxy-authorization", "cookie"];
const ABOUT_BODY = ["type", "encoding", "language", "location", "length"].map(
  (name) => `content-${name}`,
);
const BOUND = ["https://api.co", "https://two.co/", "not an origin", ""];

it("sends a saved header to its own origins only, whatever redirects say", async () => {
  const report = await checkProperty(
    async (draw) => {
      const method = draw.pick(["GET", "POST", "PUT", "HEAD"]);
      const hasBody = method === "POST" || method === "PUT";
      const mode = draw.pick(["follow", "follow", "manual", "error"] as const);
      const asRequest = draw.pick([false, true]);
      const chain = [draw.pick(PLACES)];
      const statuses: number[] = [];
      for (let left = draw.choice(5); left > 0; left--) {
        statuses.push(draw.pick([307, 301, 302, 303, 308]));
        chain.push(draw.pick(PLACES));
      }
      const last = draw.pick([200, 401, 304]);
      const sent: { url: string; init: RequestInit; headers: Headers }[] = [];
      const base = async (url: RequestInfo | URL, init?: RequestInit) => {
        sent.push({
          url: String(url),
          init: init!,
          headers: new Headers(init!.headers),
        });
        const at = sent.length - 1;
        return at < statuses.length
          ? new Response(null, {
              status: statuses[at],
              headers: { location: chain[at + 1]!.url },
            })
          : new Response(null, { status: last });
      };
      const names = draw.pick([["X-Api-Key"], ["x-api-key", "X-Other"]]);
      const init: RequestInit = {
        method,
        redirect: mode,
        headers: {
          "x-api-key": "saved",
          ...Object.fromEntries(OTHERS.map((name) => [name, "other"])),
          ...Object.fromEntries(ABOUT_BODY.map((name) => [name, "5"])),
          accept: "*/*",
        },
        ...(hasBody ? { body: "hello" } : {}),
      };
      const bound = bindCredentialHeaders(base as typeof fetch, {
        headerNames: names,
        boundOrigins: BOUND,
      });
      const first = chain[0]!.url;
      const response = asRequest
        ? await bound(new Request(first, init))
        : await bound(first, init);

      const hops = mode === "follow" ? chain.length : 1;
      draw.note(`${mode} ${chain.map((place) => place.url).join(" > ")}`);
      draw.note(`${method} then ${statuses.join(", ")}, then ${last}`);
      if (sent.length !== hops) return "every redirect is followed, when asked";
      if (
        response.status !== (mode === "follow" ? last : (statuses[0] ?? last))
      ) {
        return "the last answer is returned";
      }
      let now = method;
      let body = hasBody;
      let left = false;
      for (const [at, request] of sent.entries()) {
        const place = chain[at]!;
        draw.note(
          `${request.init.method} ${request.url} key ${request.headers.has("x-api-key")}`,
        );
        if (at > 0) {
          const status = statuses[at - 1]!;
          left ||= chain[at - 1]!.origin !== place.origin;
          const rewritten =
            status === 303
              ? now !== "GET" && now !== "HEAD"
              : (status === 301 || status === 302) && now === "POST";
          if (rewritten) [now, body] = ["GET", false];
        }
        if (new URL(request.url).href !== new URL(place.url).href)
          return "in order";
        if (request.headers.has("x-api-key") !== place.bound) {
          return "the saved header is sent to its own origins, and only there";
        }
        if (OTHERS.some((name) => request.headers.has(name) === left)) {
          return "other credentials stay until a redirect leaves their origin";
        }
        if (request.headers.get("accept") !== "*/*")
          return "ordinary headers stay";
        if (request.init.method !== now)
          return "the method follows the standard";
        const text = request.init.body
          ? await new Response(request.init.body).text()
          : undefined;
        if (text !== (body ? "hello" : undefined))
          return "and so does the body";
        const described = body || !hasBody || now === method;
        if (ABOUT_BODY.some((name) => request.headers.has(name) !== described))
          return "with its headers";
        if (request.init.redirect !== (mode === "follow" ? "manual" : mode)) {
          return "no redirect is followed out of sight";
        }
        if (place.bound && left) draw.saw("came back to a bound origin");
        if (!place.bound) draw.saw("reached an unbound origin");
      }
    },
    { runs: 3_000, seed: 8 },
  );
  expect(report.saw["came back to a bound origin"]).toBeGreaterThan(300);
  expect(report.saw["reached an unbound origin"]).toBeGreaterThan(1_000);
});

it("sends a body again after a redirect, or says it cannot", async () => {
  const bytes = new TextEncoder().encode("a=1");
  await checkProperty(
    async (draw) => {
      const [kind, body] = draw.pick([
        ["text", "a=1"],
        ["form", new URLSearchParams({ a: "1" })],
        ["bytes", bytes],
        ["buffer", bytes.buffer],
        ["file", new Blob([bytes])],
        ["stream", new Blob([bytes]).stream()],
      ] as const);
      const status = draw.pick([308, 303]);
      const got: (string | undefined)[] = [];
      const base = async (_: RequestInfo | URL, init?: RequestInit) => {
        const read = init?.body && kind !== "stream";
        got.push(read ? await new Response(init.body).text() : undefined);
        return new Response(null, {
          status: got.length === 1 ? status : 200,
          headers: { location: "/next" },
        });
      };
      const bound = bindCredentialHeaders(base as typeof fetch, {
        headerNames: ["x-api-key"],
        boundOrigins: BOUND,
      });
      const failure = await bound(new URL("https://api.co/a"), {
        method: "POST",
        body,
      }).then(
        () => undefined,
        (error: Error) => error.message,
      );
      draw.note(`${kind}, ${status}: ${JSON.stringify(got)} ${failure}`);
      if (kind === "stream" && status === 308) {
        return got.length === 1 && failure?.includes("streamed body")
          ? undefined
          : "a stream is gone once sent";
      }
      if (failure) return "anything else can be sent again";
      if (got.length !== 2) return "the redirect is followed";
      if (kind !== "stream" && got[0] !== "a=1") return "the body is sent";
      if (got[1] !== (status === 308 ? "a=1" : undefined)) {
        return "and sent again when the redirect keeps it";
      }
    },
    { everyCase: true, maxCases: 100 },
  );
});

it("gives up on a redirect that never ends", async () => {
  for (const [redirects, ends] of [
    [20, true],
    [21, false],
  ] as const) {
    let sent = 0;
    const base = async () =>
      new Response(null, {
        status: sent++ < redirects ? 302 : 200,
        headers: { location: "/again" },
      });
    const answer = bindCredentialHeaders(base as typeof fetch, {
      headerNames: ["x-api-key"],
      boundOrigins: BOUND,
    })("https://api.co/a");
    if (ends) expect((await answer).status).toBe(200);
    else await expect(answer).rejects.toThrow("Too many redirects");
  }
});

it("has no site for anything that isn't a web address", () => {
  for (const useless of [
    "",
    "  ",
    null,
    undefined,
    "api.co",
    "file:///etc/hosts",
    "data:text/plain,x",
    "ws://api.co",
    "https://./",
  ]) {
    expect(credentialOrigin(useless), String(useless)).toBeNull();
  }
});
