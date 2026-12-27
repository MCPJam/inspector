import { afterEach, expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import {
  callbackMatchesPending,
  clearPendingAuthorization,
  handoffRequestPath,
  matchHandoffRoute,
  readCallbackParams,
  readClaimedHandoff,
  readPendingAuthorization,
  rememberClaimedHandoff,
  rememberHandoffSignInReturn,
  rememberPendingAuthorization,
  takeHandoffSignInReturn,
} from "../server-connection-handoff";

/** What a connect link's page remembers, and what it takes for its own. */
const ORIGIN = "https://app.example";
const MINUTE = 60_000;

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});

it("opens only for a connect link or its request page", async () => {
  await checkProperty(
    (draw) => {
      const id = draw.pick(["tok_1-A", "request", "", "a.b", "a%20b"]);
      const start = draw.pick(["/connect/server", "/connect", "/x", ""]);
      const middle = draw.pick(["", "/request", "/other"]);
      const end = draw.pick(["", "/", "//", "/a/b"]);
      const path = `${start}${middle}/${id}${end}`;
      const route = matchHandoffRoute(path);
      draw.note(`${path}: ${JSON.stringify(route)}`);

      const ours = start === "/connect/server" && (end === "" || end === "/");
      const isLink = ours && middle === "" && id === "tok_1-A";
      const isRequest =
        ours && middle === "/request" && (id === "tok_1-A" || id === "request");
      const wanted = isLink
        ? { kind: "claim", handoffToken: id }
        : isRequest
          ? { kind: "request", requestId: id }
          : null;
      if (JSON.stringify(route) !== JSON.stringify(wanted))
        return "only a link or a request page is recognized";
      if (isRequest && !path.startsWith(handoffRequestPath(id)))
        return "a request page's address names its request";
    },
    { everyCase: true, maxCases: 300 },
  );
});

it("takes an answer only when it belongs to the sign-in this tab sent", async () => {
  const { saw } = await checkProperty(
    (draw) => {
      sessionStorage.clear();
      const sent = draw.pick(["?state=mine", "?state=", ""]);
      rememberPendingAuthorization(
        "r",
        `https://as.example/authorize${sent}`,
        0,
      );
      const cleared = draw.pick([false, true]);
      if (cleared) clearPendingAuthorization();
      const at = draw.pick([0, 60 * MINUTE - 1, 60 * MINUTE]);

      const answer = draw.pick([
        "?state=mine&code=c",
        "?state=mine&error=access_denied",
        "?state=mine",
        "?state=other&code=c",
        "?code=c",
      ]);
      const taken = callbackMatchesPending(
        readPendingAuthorization(at),
        readCallbackParams(answer),
      );
      draw.note(
        `sent ${sent}, cleared ${cleared}, ${answer} at ${at}: ${taken}`,
      );
      const waiting = sent === "?state=mine" && !cleared && at < 60 * MINUTE;
      const complete =
        answer.startsWith("?state=mine&") && answer !== "?state=mine";
      if (taken) draw.saw("taken");
      if (taken !== (waiting && complete))
        return "only the answer to this tab's sign-in, within an hour, is taken";
    },
    { everyCase: true, maxCases: 200 },
  );
  expect(saw["taken"]).toBeGreaterThan(0);
});

it("returns to a page of this site, once, within 15 minutes", async () => {
  const { saw } = await checkProperty(
    (draw) => {
      sessionStorage.clear();
      const path = draw.pick([
        "/connect/server/tok?x=1#y",
        "/",
        "//evil.example/x",
        "/\\evil.example",
        "https://evil.example/",
        "javascript:alert(1)",
        "",
      ]);
      const ours = path === "/" || path.startsWith("/connect");
      const nonce = rememberHandoffSignInReturn(path, ORIGIN, 0);
      const asked = draw.pick([nonce, "other", undefined]);
      const at = draw.pick([0, 15 * MINUTE - 1, 15 * MINUTE]);
      const back = takeHandoffSignInReturn(asked, ORIGIN, at);
      draw.note(`${path}, ${asked} at ${at}: ${back}`);

      const wanted = ours && asked === nonce && at < 15 * MINUTE;
      if (back !== (wanted ? path : null))
        return "only a page of this site, for its own sign-in, is returned to";
      if (wanted) draw.saw("returned");
      if (takeHandoffSignInReturn(nonce, ORIGIN, 0) !== null)
        return "a return is used once";
    },
    { everyCase: true, maxCases: 200 },
  );
  expect(saw["returned"]).toBeGreaterThan(0);
});

it("reopens a used link as its request, for an hour", () => {
  rememberClaimedHandoff("link", "request", 0);
  expect(readClaimedHandoff("link", 60 * MINUTE - 1)).toBe("request");
  expect(readClaimedHandoff("link", 60 * MINUTE)).toBeNull();
  expect(readClaimedHandoff("unknown", 0)).toBeNull();
});

it("ignores a remembered sign-in that is damaged", async () => {
  await checkProperty(
    (draw) => {
      const good = { requestId: "r", state: "s", expiresAt: 60 * MINUTE };
      const field = draw.pick(["requestId", "state", "expiresAt"] as const);
      const text = draw.pick([
        JSON.stringify({ ...good, [field]: undefined }),
        JSON.stringify({ ...good, [field]: null }),
        JSON.stringify({ ...good, [field]: [] }),
        // Too large a number reads back as Infinity, which never expires.
        JSON.stringify(good).replace(String(good.expiresAt), "1e999"),
        "{",
        "null",
      ]);
      sessionStorage.setItem("mcpjam-server-connection-pending", text);
      draw.note(text);
      if (readPendingAuthorization(1) !== null)
        return "a damaged record is not used";
    },
    { everyCase: true, maxCases: 50 },
  );
});

it("carries on when the browser refuses to store", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  rememberPendingAuthorization("r", "https://as.example/authorize?state=s");
  rememberClaimedHandoff("link", "r");
  expect(rememberHandoffSignInReturn("/connect", ORIGIN)).toBeNull();
});
