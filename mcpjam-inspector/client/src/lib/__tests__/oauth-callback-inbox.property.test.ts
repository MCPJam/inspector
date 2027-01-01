/**
 * When a sign-in service sends someone back, only the sign-in that asked gets
 * the answer, and its code leaves the address bar before anything records the
 * page. Checked after every step of a random visit: answers arrive, pages
 * change, owners finish late, the page reloads.
 */
import { afterEach, expect, it } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import { isReplayBlockedLocation } from "@/shared/credential-urls";
import { markSignInCanceled } from "../oauth/canceled-sign-ins";
import {
  captureOAuthCallbackFromUrl,
  consumeOAuthCallbackParams,
  depositOAuthCallbackParams,
  hasPendingOAuthCallback,
  isOAuthCallbackPath,
  OAUTH_CALLBACK_EXPIRED_ERROR,
  readOAuthCallbackAttempt,
  readOAuthCallbackParams,
  resetOAuthCallbackInboxForTests,
} from "../oauth-callback-inbox";

const CALLBACKS = ["/oauth/callback", "/oauth/callback/debug"];
const OTHER_PAGES = [
  "/servers",
  // authkit-js reads this one itself.
  "/callback",
  "/oauth/callbacks",
  "/settings/integrations/github/callback",
];
const go = (url: string, state: unknown = null) =>
  window.history.replaceState(state, "", url);
const address = () => window.location.href.slice(window.location.origin.length);

function startOver(): void {
  resetOAuthCallbackInboxForTests();
  localStorage.clear();
  sessionStorage.clear();
  go("/");
}
afterEach(startOver);

it("keeps an answer for its own owner and out of the address bar", async () => {
  const report = await checkProperty(
    (draw) => {
      startOver();
      /** The answer the page should be able to read, or null. */
      let held: { path: string; params: string } | null = null;
      let count = 0;
      const attempts: string[] = [];
      const answer = (canceled = false): URLSearchParams => {
        const id = `n${++count}`;
        const params = new URLSearchParams(
          draw.pick<Record<string, string>>([
            { code: `code-${id}` },
            { error: "access_denied", error_description: "No & thanks" },
            { iss: "https://auth.co/a?b", session_state: `code-${id}` },
          ]),
        );
        params.set("state", `state-${id}`);
        if (canceled) markSignInCanceled(`state-${id}`);
        return params;
      };
      /** What a reader sees now, by the module's own description. */
      const visible = () =>
        window.location.search === "?oauth_pending=1" &&
        held?.path === window.location.pathname
          ? held.params
          : null;

      for (let left = draw.choice(9); left >= 0; left--) {
        const step = draw.pick([
          "arrives",
          "deposited",
          "leaves",
          "returns",
          "consumed",
          "late owner",
          "reloads",
          "canceled",
          "other page",
        ] as const);
        const path = draw.pick(CALLBACKS);
        const history = { idx: draw.choice(3) };
        if (step === "arrives" || step === "canceled") {
          const params = answer(step === "canceled");
          const marked = draw.pick(["", "&oauth_pending=1"]);
          go(`${path}?${params}${marked}`, history);
          const captured = captureOAuthCallbackFromUrl();
          if (step === "canceled") {
            if (captured) return "a canceled sign-in's answer is not taken";
            if (address() !== "/servers") return "its page opens on Servers";
          } else {
            held = { path, params: `${params}` };
            if (!captured) return "an answer is taken";
            if (address() !== `${path}?oauth_pending=1`)
              return "only a marker is left";
            if (window.history.state?.idx !== history.idx)
              return "history state is kept";
          }
        } else if (step === "deposited") {
          const params = answer();
          held = { path, params: `${params}` };
          params.set("oauth_pending", "1");
          const target = depositOAuthCallbackParams(params, path);
          if (target !== `${path}?oauth_pending=1`)
            return "a deposit names its page only";
          if (draw.pick([true, false])) go(target);
        } else if (step === "leaves") {
          go(draw.pick(OTHER_PAGES));
        } else if (step === "returns") {
          go(`${path}?oauth_pending=1`);
        } else if (step === "consumed") {
          const mine = draw.pick([undefined, readOAuthCallbackAttempt()]);
          const seen = visible();
          const took = consumeOAuthCallbackParams(mine);
          if ((took?.toString() ?? null) !== seen)
            return "the owner gets the answer";
          held = null;
        } else if (step === "late owner") {
          const old = attempts.filter(
            (id) => id !== readOAuthCallbackAttempt(),
          );
          if (old.length === 0) continue;
          draw.saw("late owner");
          if (consumeOAuthCallbackParams(draw.pick(old)) !== null) {
            return "a late owner gets nothing";
          }
        } else if (step === "reloads") {
          resetOAuthCallbackInboxForTests();
          held = null;
          const waiting = window.location.search === "?oauth_pending=1";
          if (captureOAuthCallbackFromUrl() !== waiting)
            return "a reload is answered";
          if (waiting) {
            draw.saw("reloaded while waiting");
            const params = readOAuthCallbackParams();
            if (params?.get("error") !== OAUTH_CALLBACK_EXPIRED_ERROR) {
              return "a reload says the answer expired";
            }
            if (!params.get("error_description")) return "and why";
            held = { path: window.location.pathname, params: `${params}` };
          }
        } else {
          const url = `${draw.pick(OTHER_PAGES)}?${answer()}`;
          go(url);
          if (captureOAuthCallbackFromUrl())
            return "other pages are left alone";
          if (address() !== url) return "with their address as it was";
          if (readOAuthCallbackParams()) return "and nothing is read from them";
          go("/servers");
        }

        draw.note(`${step}: ${address()} holding ${held?.params}`);
        const expected = visible();
        const read = readOAuthCallbackParams();
        if ((read?.toString() ?? null) !== expected)
          return "readers see the held answer";
        read?.delete("state");
        if ((readOAuthCallbackParams()?.toString() ?? null) !== expected) {
          return "reading changes nothing";
        }
        if (
          hasPendingOAuthCallback() !==
          /(^|&)(code|error)=/.test(expected ?? "")
        ) {
          return "only a code or an error is an answer";
        }
        const attempt = readOAuthCallbackAttempt();
        if ((attempt === null) !== (expected === null))
          return "an answer has an attempt";
        if (attempt !== null) {
          const fresh = ["arrives", "deposited", "reloads"].includes(step);
          if (fresh && attempts.includes(attempt))
            return "every answer has its own attempt";
          attempts.push(attempt);
        }
        const outside =
          address() +
          JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);
        if (outside.includes("code-n")) return "a code is held in memory only";
      }
    },
    { runs: 3_000, seed: 21 },
  );
  expect(report.saw["late owner"]).toBeGreaterThan(200);
  expect(report.saw["reloaded while waiting"]).toBeGreaterThan(200);
});

it("owns exactly the callback pages, which replays never record", () => {
  for (const pathname of CALLBACKS) {
    expect([
      isOAuthCallbackPath(pathname),
      isReplayBlockedLocation({ pathname }),
    ]).toEqual([true, true]);
  }
  expect(OTHER_PAGES.filter(isOAuthCallbackPath)).toEqual([]);
});
