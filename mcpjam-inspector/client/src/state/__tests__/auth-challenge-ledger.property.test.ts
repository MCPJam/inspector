/**
 * Sign-in in the middle of a chat. One click opens at most one sign-in, and
 * only its own answer lets the call that asked for it go on. Checked against a
 * plain list of which call waits for which answer: clicks, answers, successes,
 * damaged storage and time.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import type { AuthChallengeSignal } from "@mcpjam/sdk/browser";
import type { ServerWithName } from "../app-types";

const { initiateOAuth, clearOAuthData } = vi.hoisted(() => ({
  initiateOAuth: vi.fn(),
  clearOAuthData: vi.fn(),
}));
vi.mock("@/lib/oauth/mcp-oauth", () => ({
  clearOAuthData,
  clearOAuthFlowState: () => {},
  hasOAuthConfig: () => false,
  initiateOAuth,
  readStoredDiscoveryScopes: () => undefined,
  readStoredOAuthConfig: () => ({}),
  resolveStoredIssuer: () => "https://as.example",
}));

import {
  applyToolCallAuthChallenge,
  hasAuthChallengeAwaitingCallback,
  markAuthChallengeSignedIn,
  resetAuthChallenge,
} from "../oauth-orchestrator";
import { authorizationFlowDigest } from "@/lib/oauth/flow-digest";
import { SCOPE_STEP_UP_LIVE_TTL_MS } from "@/shared/scope-step-up";

const NAMES = ["orders", "mail"] as const;
const ATTEMPT = {
  projectId: "p1",
  serverId: "s1",
  surface: "chat",
  callId: "c1",
};
const ATTEMPTS = [
  ATTEMPT,
  { ...ATTEMPT, callId: "c2" },
  { ...ATTEMPT, serverId: "s2" },
  { ...ATTEMPT, surface: "compare" },
  { ...ATTEMPT, chatSessionId: "chat" },
];
const TOOLS = ["list", "send"] as const;

interface Entry {
  name: string;
  phase: "awaiting" | "signed in";
  /** The `state` its redirect carried. */
  state: string;
  until: number;
}

const serverNamed = (name: string) =>
  ({
    name,
    config: { type: "http", url: `https://${name}.example/mcp` },
    lastConnectionTime: new Date(0),
    connectionStatus: "connected",
    retryCount: 0,
    enabled: true,
    useOAuth: false,
  }) as ServerWithName;

const signal = (
  effectiveAuth: AuthChallengeSignal["effectiveAuth"],
): AuthChallengeSignal => ({
  source: "http_401",
  error: "invalid_token",
  effectiveAuth,
  facets: {
    challengeHeader: "bearer",
    hasResourceMetadata: false,
    hasScope: false,
    hasErrorParams: false,
  },
});

const STEPS = [
  "challenge",
  "click",
  "click",
  "answer",
  "answer",
  "success",
  "wait",
  "damage",
] as const;

async function take(
  draw: Draw,
  entries: Map<string, Entry>,
  states: string[],
): Promise<string | undefined> {
  const step = draw.pick(STEPS);
  const name = draw.pick(NAMES);
  const attempt = draw.pick(ATTEMPTS);
  const operation = {
    method: "tools/call" as const,
    operation: draw.pick(TOOLS),
  };
  const key = JSON.stringify([name, attempt, operation.operation]);
  const held = entries.get(key);
  const options = { operation, attempt };
  draw.saw(step);
  draw.note(`${step} ${key}: ${held?.phase ?? "nothing"} ${held?.state ?? ""}`);

  if (step === "challenge" || step === "click") {
    const confirmed = step === "click";
    const auth = draw.pick([
      "discover",
      "oauth",
      "discover",
      "oauth",
      "none",
      "bearer",
      "xaa",
      undefined,
    ] as const);
    const end = draw.pick(["redirects", "redirects", "fails", "throws"]);
    const state = `state-${states.length}`;
    let told: string | undefined;
    initiateOAuth.mockReset();
    initiateOAuth.mockImplementation(async (flow) => {
      if (end === "throws") throw new Error("no browser");
      if (end === "fails") return { success: false, error: "refused" };
      await flow.onAuthorizationRedirect({ state });
      return { success: true };
    });
    const outcome = await applyToolCallAuthChallenge(
      serverNamed(name),
      signal(auth),
      { ...options, confirmed, onAuthorizationFlow: (f) => (told = f.digest) },
    ).then(
      (result) => result.kind,
      () => "threw",
    );
    draw.note(`${auth} ${end}: ${outcome}`);
    const allowed = auth === "discover" || auth === "oauth";
    const starts = allowed && held?.phase !== "signed in" && confirmed;
    if (initiateOAuth.mock.calls.length !== (starts ? 1 : 0)) {
      return "only a click on a server that offers sign-in starts one";
    }
    const expected = !allowed
      ? "blocked"
      : held?.phase === "signed in"
        ? "permanent"
        : !confirmed
          ? "pendingConnect"
          : end === "throws"
            ? "threw"
            : "started";
    if (outcome !== expected) return `the outcome is ${expected}`;
    if (!starts) return;
    entries.delete(key);
    if (end !== "redirects") return;
    states.push(state);
    entries.set(key, {
      name,
      phase: "awaiting",
      state,
      until: Date.now() + SCOPE_STEP_UP_LIVE_TTL_MS,
    });
    if (told !== (await authorizationFlowDigest(state))) {
      return "the caller learns the digest of the flow it started";
    }
  } else if (step === "answer") {
    // Mostly an answer something waits for, sometimes one nothing does.
    const asked = draw.pick([
      ...entries.values(),
      ...entries.values(),
      { name, state: states[0] },
      { name, state: "unknown" },
      { name, state: undefined },
    ]);
    const { state } = asked;
    const server = draw.pick([asked.name, asked.name, name]);
    const completed = [...entries.values()].filter(
      (entry) =>
        entry.name === server &&
        entry.phase === "awaiting" &&
        entry.state === state,
    );
    const digest = state && (await authorizationFlowDigest(state));
    const count = markAuthChallengeSignedIn(server, digest);
    if (count !== completed.length) {
      return "an answer completes exactly the sign-in it belongs to";
    }
    for (const entry of completed) entry.phase = "signed in";
    if (count) draw.saw("completed");
  } else if (step === "success") {
    resetAuthChallenge(serverNamed(name), operation, attempt);
    entries.delete(key);
  } else if (step === "wait") {
    const some = [...entries.values()].map((entry) => entry.until - Date.now());
    const time = draw.pick([1_000, ...some, ...some.map((left) => left - 1)]);
    vi.advanceTimersByTime(Math.max(0, time));
    for (const [id, entry] of entries) {
      if (entry.until > Date.now()) continue;
      entries.delete(id);
      draw.saw("expired");
    }
  } else {
    // Another version of the app, or a full disk, left something else there.
    for (const stored of Object.keys(sessionStorage)) {
      if (draw.choice(1) === 0) continue;
      const entry = JSON.parse(sessionStorage.getItem(stored)!);
      sessionStorage.setItem(
        stored,
        draw.pick([
          "{",
          "{}",
          JSON.stringify({ ...entry, expiresAt: "soon" }),
          JSON.stringify({ ...entry, operation: { attempt: {} } }),
        ]),
      );
      const [id] =
        [...entries].find(([, item]) => item.state === stateOf(entry)) ?? [];
      if (id) entries.delete(id);
    }
  }
}

/** The digest to `state` table, filled as flows start. */
const digests = new Map<string, string>();
const stateOf = (entry: { flowDigest?: string }) =>
  digests.get(entry.flowDigest ?? "");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  return () => {
    vi.useRealTimers();
    sessionStorage.clear();
  };
});

it("signs in once per call, and only for the answer to its own flow", async () => {
  const report = await checkProperty(
    async (draw) => {
      sessionStorage.clear();
      digests.clear();
      const entries = new Map<string, Entry>();
      const states: string[] = [];
      for (let left = draw.choice(14); left >= 0; left--) {
        const broke = await take(draw, entries, states);
        if (broke) return broke;
        for (const state of states.slice(digests.size)) {
          digests.set((await authorizationFlowDigest(state))!, state);
        }
        for (const name of NAMES) {
          const waiting = [...entries.values()].some(
            (entry) => entry.name === name && entry.phase === "awaiting",
          );
          if (hasAuthChallengeAwaitingCallback(name) !== waiting) {
            return "a server waits while one of its sign-ins is open";
          }
        }
        if (Object.keys(sessionStorage).length > entries.size) {
          return "what expired or broke is cleaned up";
        }
        if (/state-\d/.test(JSON.stringify({ ...sessionStorage }))) {
          return "the state itself is never stored";
        }
        if (clearOAuthData.mock.calls.length) {
          return "existing tokens stay until the callback succeeds";
        }
      }
    },
    { runs: 3_000, seed: 20261228 },
  );
  for (const step of STEPS) expect(report.saw[step], step).toBeGreaterThan(500);
  expect(report.saw.completed).toBeGreaterThan(300);
  expect(report.saw.expired).toBeGreaterThan(200);
});
