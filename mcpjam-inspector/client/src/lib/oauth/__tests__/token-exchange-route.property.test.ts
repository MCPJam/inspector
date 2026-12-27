/**
 * Who finishes a sign-in that needs a server's saved client secret. The backend
 * does it whenever it can. If it can't reach the sign-in service, the local app
 * does, but only for someone allowed to read that secret.
 */
import { expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import { WebApiError } from "@/lib/apis/web/base";

const app = vi.hoisted(() => ({
  hosted: false,
  marker: null as Record<string, unknown> | null,
  readSecret: vi.fn(),
}));
vi.mock("@/lib/config", async (original) => ({
  ...(await original<object>()),
  get HOSTED_MODE() {
    return app.hosted;
  },
}));
vi.mock("@/lib/hosted-oauth-callback", () => ({
  readHostedOAuthPendingMarker: () => app.marker,
}));
vi.mock("@/lib/apis/hosted-oauth-client-secret-api", () => ({
  fetchOAuthClientSecret: app.readSecret,
}));

import {
  backendCanUseTokenEndpoint,
  decideTokenExchangeRoute,
  mayExchangeTokensOnBackend,
  planTokenExchange,
  SAVED_SECRET_UNREACHABLE_ERROR,
} from "../token-exchange-route";

it("sends a saved secret only where it may be used", async () => {
  await checkProperty(
    (draw) => {
      const facts = {
        hosted: draw.pick([false, true]),
        usesSavedSecret: draw.pick([false, true]),
        backendCanExchange: draw.pick([false, true]),
        canReadSavedSecret: draw.pick([undefined, false, true]),
      };
      const route = decideTokenExchangeRoute(facts);
      draw.note(`${JSON.stringify(facts)}: ${route}`);
      if (facts.hosted) {
        return route === "backend" ? undefined : "hosted uses the backend";
      }
      if (!facts.usesSavedSecret) {
        return route === "browser" ? undefined : "no secret, no backend";
      }
      if (!["backend", "browser", "blocked"].includes(route)) {
        return "there are three routes";
      }
      if (route === "browser") {
        if (!facts.canReadSavedSecret) {
          return "the browser never gets a secret this user may not read";
        }
        if (facts.backendCanExchange) return "the backend is preferred";
      }
      if ((route === "backend") !== facts.backendCanExchange) {
        return "the backend is used exactly when it can be";
      }
      if (route === "blocked" && facts.canReadSavedSecret) {
        return "a sign-in is blocked only when nothing works";
      }
    },
    { everyCase: true, maxCases: 100 },
  );
});

/** Addresses only this machine or this network can reach. */
const LOCAL = [
  "localhost",
  "auth.localhost",
  "127.0.0.1",
  "127.9.9.9",
  "[::1]",
  "[fd00::1]",
  "10.0.0.5",
  "172.16.0.9",
  "192.168.1.20",
  "169.254.169.254",
  "keycloak",
  "host.docker.internal",
  "auth.local",
];
const PUBLIC = ["auth.example.com", "8.8.8.8", "[2001:4860:4860::8888]"];

it("offers the backend only public https token endpoints", async () => {
  const report = await checkProperty(
    (draw) => {
      const scheme = draw.pick(["https:", "HTTPS:", "http:", "ftp:"]);
      const host = draw.pick([...PUBLIC, ...LOCAL]);
      const dot = host.startsWith("[") ? "" : draw.pick(["", "."]);
      const url = `${scheme}//${draw.pick(["", "user@"])}${host}${dot}${draw.pick(["", ":8443"])}${draw.pick(["", "/token", "/a.b/token?x=auth.example.com"])}`;
      draw.note(url);
      const expected =
        scheme.toLowerCase() === "https:" && PUBLIC.includes(host);
      if (expected) draw.saw("public");
      if (backendCanUseTokenEndpoint(url) !== expected) {
        return expected ? "a public address works" : "a local one is refused";
      }
    },
    { everyCase: true, maxCases: 5_000 },
  );
  expect(report.saw.public).toBeGreaterThan(50);
  for (const text of ["", "not a url", "//auth.example.com/token", "https://"])
    expect(backendCanUseTokenEndpoint(text), text).toBe(false);
});

it("plans a sign-in only for the server it started from", async () => {
  const server = { serverName: "Files", serverUrl: "https://files.co/mcp" };
  const pin = { projectId: "p1", serverId: "s1", surface: "project" };
  const target = { projectId: "p1", serverId: "s1" };
  const report = await checkProperty(
    async (draw) => {
      app.hosted = draw.pick([false, true]);
      const usesSavedSecret = draw.pick([true, false]);
      const reachable = draw.pick([false, true]);
      const other = draw.pick([
        {},
        null,
        { projectId: undefined },
        { serverId: undefined },
        { surface: "chat" },
        { serverName: "Other" },
        { serverUrl: "https://other.co/mcp" },
      ]);
      app.marker = other && { ...server, ...pin, ...other };
      const pinned = other !== null && Object.keys(other).length === 0;
      const answer = draw.pick(["secret", 403, 404, 500, "offline"] as const);
      const failure =
        typeof answer === "number"
          ? new WebApiError(answer, null, "refused")
          : new Error("offline");
      app.readSecret.mockReset().mockImplementation(async () => {
        if (answer === "secret") return { clientSecret: "s3cret" };
        throw failure;
      });
      draw.note(JSON.stringify({ ...app, usesSavedSecret, reachable, answer }));

      const plan = await planTokenExchange({
        ...server,
        usesSavedSecret,
        tokenEndpoint: reachable ? "https://auth.co/token" : "https://nas/t",
      }).catch((error: unknown) => error);

      const asked = usesSavedSecret && pinned && !app.hosted && !reachable;
      if (app.readSecret.mock.calls.length !== (asked ? 1 : 0)) {
        return "the secret is read only when that decides the route";
      }
      if (asked && app.readSecret.mock.calls[0]![0].serverId !== "s1") {
        return "and only the pinned server's";
      }
      if (usesSavedSecret && !pinned) {
        draw.saw("not pinned");
        return plan instanceof Error && /Reopen the project/.test(plan.message)
          ? undefined
          : "a sign-in that names no server, or another one, stops";
      }
      if (asked && answer === 403) {
        draw.saw("may not read it");
        return plan instanceof Error &&
          plan.message === SAVED_SECRET_UNREACHABLE_ERROR
          ? undefined
          : "someone who may not read the secret is told what to do";
      }
      if (asked && answer !== "secret") {
        return plan === failure ? undefined : "any other failure is passed on";
      }
      const backend = app.hosted || (usesSavedSecret && reachable);
      const expected = {
        route: backend ? "backend" : "browser",
        ...(usesSavedSecret ? { savedSecretTarget: target } : {}),
      };
      if (JSON.stringify(plan) !== JSON.stringify(expected)) {
        return "the plan names the route and the server, never the secret";
      }
      if (backend && !mayExchangeTokensOnBackend({ hasClientSecret: true })) {
        return "a backend route was announced before the redirect";
      }
    },
    { everyCase: true, maxCases: 1_000 },
  );
  expect(report.saw["not pinned"]).toBeGreaterThan(50);
  expect(report.saw["may not read it"]).toBe(1);
  app.hosted = false;
  expect(mayExchangeTokensOnBackend({})).toBe(false);
  expect(mayExchangeTokensOnBackend({ hasClientSecret: false })).toBe(false);
  app.hosted = true;
  expect(mayExchangeTokensOnBackend({})).toBe(true);
});
