/**
 * What a chat may act on. A request to sign in sends someone to another site,
 * so one field of the wrong form is enough to ignore it.
 */
import { expect, it } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  authChallengeCancelledText,
  authChallengeMayHaveRunText,
  isAuthChallengeNoticeDataPart,
  isAuthChallengeNoticeEvent,
  isAuthRequiredDataPart,
  isAuthRequiredEvent,
} from "../auth-challenge";

const operation = { method: "tools/call", operation: "search" };

const REQUIRED = {
  version: 1,
  kind: "auth_required",
  serverId: "server",
  toolCallId: "call",
  operation,
  source: "http_401",
  effectiveAuth: "discover",
  action: "prompt",
  readOnly: false,
  expiresAt: 1,
};
const NOTICE = {
  version: 1,
  kind: "auth_challenge_notice",
  serverId: "server",
  toolCallId: "call",
  operation,
  source: "http_401",
  action: "passthrough",
  reason: "not-honored",
  explanation: "why",
};

const TEXT = { good: ["x", ""], bad: [null, 1, {}] };
const ID = { good: ["x"], bad: ["", null, 1] };
const ANY_ID = { good: ["x"], bad: [null, 1] };
const SOURCE = {
  good: ["http_401", "tool_result_meta"],
  bad: ["", "http_403", "HTTP_401", null],
};
const OPERATION = {
  good: ["tools/call", "resources/read", "prompts/get"].map((method) => ({
    method,
    operation: "x",
  })),
  bad: [
    null,
    "tools/call",
    [operation],
    { method: "tools/list", operation: "x" },
    { method: "tools/call" },
    { method: "tools/call", operation: "" },
  ],
};

/** Every field of both events. A field in neither base event is optional. */
const FIELDS: Record<
  "required" | "notice",
  Record<string, { good: unknown[]; bad: unknown[] }>
> = {
  required: {
    version: { good: [1], bad: [0, 2, "1", null] },
    kind: { good: ["auth_required"], bad: ["auth_challenge_notice", null] },
    continuationId: ID,
    serverId: ID,
    serverName: TEXT,
    connectionId: ID,
    toolCallId: ID,
    operation: OPERATION,
    source: SOURCE,
    // Only a method that can start a sign-in.
    effectiveAuth: {
      good: ["discover", "oauth"],
      bad: ["xaa", "bearer", "none", "", null],
    },
    action: { good: ["prompt", "notify"], bad: ["passthrough", "", null] },
    readOnly: { good: [true, false], bad: ["true", 1, null] },
    requiredScope: TEXT,
    resourceMetadataUrl: TEXT,
    errorDescription: TEXT,
    expiresAt: { good: [0, 1.5], bad: ["1", NaN, Infinity, null] },
  },
  notice: {
    version: { good: [1], bad: [0, 2, "1", null] },
    kind: { good: ["auth_challenge_notice"], bad: ["auth_required", null] },
    serverId: ANY_ID,
    serverName: TEXT,
    toolCallId: ANY_ID,
    operation: OPERATION,
    source: SOURCE,
    action: { good: ["prompt", "notify", "passthrough"], bad: ["", null] },
    reason: {
      good: [
        "honored",
        "not-honored",
        "missing-bearer-header",
        "missing-resource-metadata",
        "missing-oauth2-scheme",
        "schemes-unresolved",
        "missing-error-params",
        "auth-method-blocked",
        "repeat-after-sign-in",
      ],
      bad: ["", "other", null],
    },
    effectiveAuth: {
      good: ["discover", "oauth", "xaa", "bearer", "none"],
      bad: ["", "basic", null],
    },
    explanation: TEXT,
  },
};

const EVENTS = {
  required: {
    base: REQUIRED,
    type: "data-auth-required",
    isEvent: isAuthRequiredEvent,
    isPart: isAuthRequiredDataPart,
  },
  notice: {
    base: NOTICE,
    type: "data-auth-challenge-notice",
    isEvent: isAuthChallengeNoticeEvent,
    isPart: isAuthChallengeNoticeDataPart,
  },
} as const;

function changed(draw: Draw, which: "required" | "notice") {
  const { base } = EVENTS[which];
  const [name, values] = draw.pick(Object.entries(FIELDS[which]));
  const how = draw.pick(["good", "bad", "missing"] as const);
  const event: Record<string, unknown> = { ...base };
  if (how === "missing") delete event[name];
  else event[name] = draw.pick(values[how]);
  const valid = how === "good" || (how === "missing" && !(name in base));
  draw.note(`${which} with ${how} ${name}: ${JSON.stringify(event[name])}`);
  return { event, valid };
}

it("takes a sign-in event only when every field has the right form", async () => {
  const report = await checkProperty(
    (draw) => {
      const which = draw.pick(["required", "notice"] as const);
      const { event, valid } = changed(draw, which);
      const { type, isEvent, isPart } = EVENTS[which];
      const other = EVENTS[which === "required" ? "notice" : "required"];
      draw.saw(valid ? "taken" : "ignored");
      if (isEvent(event) !== valid) return "one wrong field is enough";
      if (isPart({ type, data: event }) !== valid) {
        return "a part is as good as its event";
      }
      if (isPart({ type: other.type, data: event }) || isPart(event)) {
        return "a part says what it is";
      }
      if (other.isEvent(event)) return "a notice never asks for a sign-in";
      if (!isEvent({ ...event, future: 1 }) !== !valid) {
        return "a field we do not know changes nothing";
      }
    },
    { everyCase: true, maxCases: 1_000 },
  );
  expect(report.saw).toEqual({ taken: 65, ignored: 108 });
  for (const junk of [null, undefined, "", 1, [], [REQUIRED], {}]) {
    expect(isAuthRequiredEvent(junk) || isAuthRequiredDataPart(junk)).toBe(
      false,
    );
    expect(
      isAuthChallengeNoticeEvent(junk) || isAuthChallengeNoticeDataPart(junk),
    ).toBe(false);
  }
});

it("tells the model whether the call ran, naming the server when known", () => {
  expect(authChallengeCancelledText("Mail", "send")).toBe(
    'Not run: MCP server "Mail" asked the user to sign in before "send" could run, and the user did not sign in. Do not retry this call unless the user asks.',
  );
  expect(authChallengeMayHaveRunText(undefined, "send")).toBe(
    '"send" on an MCP server was retried after the user signed in, but its result never came back, so it may have run. Do not retry this call unless the user asks.',
  );
});
