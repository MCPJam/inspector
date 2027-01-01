import { createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  isAllowedLoopbackRedirect,
  signCliAuthState,
  verifyCliAuthState,
} from "../../routes/cli-auth/state.js";
import {
  hashOauthState,
  oauthStateMatches,
  signSlackLinkState,
  verifySlackLinkState,
} from "../../routes/slack-link/state.js";
import {
  verifyHarnessProxyToken,
  verifyHarnessSessionHandle,
} from "../harness/harness-proxy-token.js";

/**
 * Every short-lived signed token this server reads back, under one set of
 * rules: it answers what was signed, until it expires, and nothing else.
 */
const SECRET = "a-secret-of-sixteen-or-more";
const NOW = 1_700_000_000_000;
const encode = (value: unknown) =>
  Buffer.from(
    typeof value === "string" ? value : JSON.stringify(value),
  ).toString("base64url");
const sign = (body: string, secret: string) =>
  `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
const text = (draw: Draw) => draw.pick(["a", "x.y", "é/+=", '{"exp":0}', " "]);
const JWT = encode({ alg: "HS256" });
const HARNESS = "https://api.mcpjam.com/harness-mcp-proxy";

afterEach(() => vi.unstubAllEnvs());

interface Kind {
  /** What the server would sign. */
  payload(draw: Draw, exp: number): Record<string, unknown>;
  sign(payload: Record<string, unknown>, secret: string): string;
  read(token: string): unknown;
  /** What reading gives back. */
  answer(payload: Record<string, unknown>): unknown;
  expires: boolean;
  /** Fields that must be there, and the wrong values that refuse a token. */
  required: Record<string, unknown[]>;
}

const harnessPayload = (value: () => string, purpose: string) => ({
  iss: HARNESS,
  purpose,
  sub: value(),
  ext: value(),
  org: value(),
  projectId: value(),
  serverId: "srv",
});
const harnessRequired = {
  iss: ["https://else.co", undefined],
  sub: ["", 1, undefined],
  ext: ["", 1, undefined],
  org: ["", 1, undefined],
  projectId: ["", 1, undefined],
  serverId: ["other", "", undefined],
};
const harnessAnswer = (payload: Record<string, unknown>) => ({
  userId: payload.sub,
  externalId: payload.ext,
  orgId: payload.org,
  projectId: payload.projectId,
  serverId: payload.serverId,
});
/** How both sign-in states are signed; the last test holds them to it. */
const signJson = (payload: Record<string, unknown>, secret: string) =>
  sign(encode(payload), secret);
const signJwt = (payload: Record<string, unknown>, secret: string) =>
  sign(`${JWT}.${encode(payload)}`, secret);

const KINDS: Record<string, Kind> = {
  "Slack link": {
    payload: (draw, exp) => ({ linkSessionId: text(draw), exp }),
    sign: signJson,
    read: (token) => verifySlackLinkState(token, SECRET, NOW),
    answer: (payload) => payload,
    expires: true,
    required: {
      linkSessionId: ["", 1, undefined],
      exp: [`${NOW * 2}`, undefined],
    },
  },
  "CLI sign-in": {
    payload: (draw, exp) => ({
      cliRedirectUri: draw.pick(["http://127.0.0.1:1/cb", "http://localhost/"]),
      cliState: draw.pick([text(draw), ""]),
      exp,
    }),
    sign: signJson,
    read: (token) => verifyCliAuthState(token, SECRET, NOW),
    answer: (payload) => payload,
    expires: true,
    required: {
      cliRedirectUri: [
        "https://evil.co",
        "http://127.0.0.1.evil.co",
        1,
        undefined,
      ],
      cliState: [1, undefined],
      exp: [`${NOW * 2}`, undefined],
    },
  },
  "harness turn": {
    payload: (draw, exp) => ({
      ...harnessPayload(() => text(draw), "harness-mcp-proxy"),
      exp: exp / 1000,
      ...draw.pick([
        {},
        { runId: "r", iterationId: "i" },
        // Half a scope is no scope.
        { runId: "r" },
        { iterationId: "i", runId: "" },
      ]),
    }),
    sign: signJwt,
    read: (token) => verifyHarnessProxyToken(token, "srv", { nowMs: NOW }),
    answer: ({ runId, iterationId, ...payload }) => ({
      ...harnessAnswer(payload),
      ...(runId && iterationId ? { runId, iterationId } : {}),
    }),
    expires: true,
    required: {
      ...harnessRequired,
      purpose: ["harness-mcp-session", "terminal", undefined],
      exp: [`${NOW}`, undefined],
    },
  },
  "harness session": {
    payload: (draw) => ({
      ...harnessPayload(() => text(draw), "harness-mcp-session"),
      lane: text(draw),
      ...draw.pick([{}, { acct: "acc" }]),
    }),
    sign: signJwt,
    read: (token) => verifyHarnessSessionHandle(token, "srv"),
    answer: ({ acct, ...payload }) => ({
      ...harnessAnswer(payload),
      laneId: payload.lane,
      ...(acct ? { connectionId: acct } : {}),
    }),
    // By design: a lane's handle is the same on every turn.
    expires: false,
    required: {
      ...harnessRequired,
      purpose: ["harness-mcp-proxy", "terminal", undefined],
      lane: ["", 1, undefined],
      acct: ["", 1, null],
    },
  },
};

it("reads back what was signed, until it expires, and nothing else", async () => {
  vi.stubEnv("COMPUTERS_TERMINAL_TOKEN_SECRET", ` ${SECRET} `);
  const report = await checkProperty(
    (draw) => {
      const name = draw.pick(Object.keys(KINDS));
      const kind = KINDS[name]!;
      const what = draw.pick([
        "as signed",
        "expiry",
        "another secret",
        "another body",
        "one character changed",
        "cut short",
        "not a payload",
        "a wrong field",
        "not a token",
      ] as const);
      const payload = kind.payload(draw, NOW + 60_000);
      const token = kind.sign(payload, SECRET);
      const dot = token.lastIndexOf(".");
      let given = token;
      let expected: unknown = null;
      if (what === "as signed") {
        expected = kind.answer(payload);
      } else if (what === "expiry") {
        // Expired AT its time, not after it.
        const left = draw.pick([1000, 0, -1000]);
        const timed = kind.payload(draw, NOW + left);
        given = kind.sign(timed, SECRET);
        if (left > 0 || !kind.expires) expected = kind.answer(timed);
      } else if (what === "another secret") {
        given = kind.sign(payload, `${SECRET}2`);
      } else if (what === "another body") {
        const other = kind.sign({ ...payload, extra: 1 }, SECRET);
        given = token.slice(0, dot) + other.slice(other.lastIndexOf("."));
      } else if (what === "one character changed") {
        const at = draw.choice(token.length - 2);
        const swap = token[at] === "A" ? "B" : "A";
        given = token.slice(0, at) + swap + token.slice(at + 1);
      } else if (what === "cut short") {
        given = token.slice(0, draw.choice(token.length - 2));
      } else if (what === "not a payload") {
        const body = encode(draw.pick(["null", "[1]", "7", '"x"', "{", ""]));
        given = sign(
          name.startsWith("harness") ? `${JWT}.${body}` : body,
          SECRET,
        );
      } else if (what === "a wrong field") {
        const field = draw.pick(Object.keys(kind.required));
        const value = draw.pick(kind.required[field]!);
        given = kind.sign({ ...payload, [field]: value }, SECRET);
        draw.note(`${field} is ${value}`);
      } else {
        given = draw.pick([
          "",
          ".",
          "..",
          "...",
          "a",
          "a.b",
          "a.b.c",
          "%%%.%%%",
          `.${token}`,
        ]);
      }
      const read = kind.read(given);
      draw.saw(`${name}: ${what}`);
      draw.note(`${name}, ${what}: ${JSON.stringify(payload)}`);
      draw.note(`read ${JSON.stringify(read)}`);
      const sorted = (value: unknown) =>
        value && JSON.stringify(Object.entries(value as object).sort());
      if (sorted(read) !== sorted(expected)) {
        return expected
          ? "what was signed is read back"
          : "anything else is refused";
      }
    },
    { runs: 20_000, seed: 12 },
  );
  expect(Object.keys(report.saw)).toHaveLength(4 * 9);
});

it("reads no harness token without a strong enough secret", () => {
  for (const secret of ["", "  ", "fifteen-letters"]) {
    vi.stubEnv("COMPUTERS_TERMINAL_TOKEN_SECRET", secret);
    const token = signJwt(
      {
        ...harnessPayload(() => "a", "harness-mcp-proxy"),
        exp: NOW,
      },
      secret.trim() || "x",
    );
    expect(verifyHarnessProxyToken(token, "srv", { nowMs: 0 })).toBeNull();
  }
});

it("sends a CLI sign-in only to this machine", async () => {
  await checkProperty(
    (draw) => {
      const scheme = draw.pick(["http", "https", "ftp", "javascript"]);
      const user = draw.pick(["", "u@", "u:p@", ":p@", "127.0.0.1@"]);
      const host = draw.pick([
        "127.0.0.1",
        "localhost",
        "LOCALHOST",
        // Browsers read these as 127.0.0.1 too.
        "127.1",
        "127.0.0.1.evil.co",
        "localhost.evil.co",
        "evil.co",
        "[::1]",
        "0.0.0.0",
      ]);
      const rest = draw.pick([
        "",
        ":1/cb",
        "/cb?x=http://evil.co",
        "#@evil.co",
      ]);
      const uri = `${scheme}://${user}${host}${rest}`;
      const local = ["127.0.0.1", "localhost", "LOCALHOST", "127.1"].includes(
        host,
      );
      draw.note(uri);
      if (
        isAllowedLoopbackRedirect(uri) !== (scheme === "http" && !user && local)
      ) {
        return "only plain http to loopback, with no user name";
      }
    },
    { everyCase: true, maxCases: 1_000 },
  );
  expect(
    ["", "not-a-url", "//127.0.0.1"].filter(isAllowedLoopbackRedirect),
  ).toEqual([]);
});

it("matches an OAuth state only against its own stored hash", async () => {
  await checkProperty(
    (draw) => {
      const states = ["a", "b", "", "é"];
      const [given, stored] = [draw.pick(states), draw.pick(states)];
      const hash = hashOauthState(stored);
      if (hash.includes(stored) && stored.length > 1)
        return "only a hash is stored";
      if (oauthStateMatches(given, hash) !== (given === stored))
        return "one state, one hash";
      const bad = draw.pick([hash.slice(1), "", "not-a-hash", stored]);
      if (oauthStateMatches(given, bad)) return "anything else does not match";
    },
    { everyCase: true, maxCases: 100 },
  );
});

it("signs both sign-in states the way they are read", () => {
  const link = { linkSessionId: "é/+=", exp: NOW };
  const cli = { cliRedirectUri: "http://localhost/", cliState: "é", exp: NOW };
  expect(signSlackLinkState(link, SECRET)).toBe(signJson(link, SECRET));
  expect(signCliAuthState(cli, SECRET)).toBe(signJson(cli, SECRET));
});
