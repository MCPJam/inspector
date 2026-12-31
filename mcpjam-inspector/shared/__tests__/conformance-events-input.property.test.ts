import { EVENTS_CHECK_CATALOG } from "@mcpjam/sdk/browser";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import {
  decodeStoredEventsInput,
  encodeStoredEventsInput,
  needsEventsReceiver,
  type EventsConformanceInput,
  type EventsConformanceModeInput,
  type EventsConformanceTriggerInput,
} from "../conformance-events-input";

const SECRET = "https://hooks.test/in?token=hunter2";
const TIMES = [
  undefined,
  100,
  5_000,
  300_000,
  0,
  99,
  300_001,
  -1,
  NaN,
  Infinity,
];
const NAMES = [undefined, "order.created", " padded ", "", "  "];
const ARGS = [undefined, {}, { id: 1, nested: { text: "a" } }];

const object = (text: string) => JSON.parse(text) as Record<string, unknown>;

/** A trigger as the form holds it, with the secret it keeps elsewhere. */
const someTrigger = (draw: Draw): EventsConformanceTriggerInput | undefined =>
  draw.choice(2) === 0
    ? undefined
    : Object.assign(
        {
          kind: draw.pick(["wait", "tool", "url"] as const),
          toolName: draw.pick(NAMES),
          toolArguments: draw.pick(ARGS),
          delayMs: draw.pick(TIMES),
        },
        draw.choice(1) ? { url: SECRET, urlBody: SECRET } : {},
      );

const someMode = (draw: Draw): EventsConformanceModeInput => ({
  enabled: draw.pick([true, false]),
  eventName: draw.pick(NAMES),
  arguments: draw.pick(ARGS),
  trigger: someTrigger(draw),
  waitForEventMs: draw.pick(TIMES),
});

/** What of a form is worth keeping: named things, and times that can be used. */
const time = (value: number | undefined, least: number) =>
  value !== undefined && value >= least && value <= 300_000 ? value : undefined;
const keptTrigger = (trigger: EventsConformanceTriggerInput | undefined) =>
  trigger && {
    kind: trigger.kind,
    toolName: trigger.toolName?.trim() || undefined,
    toolArguments: trigger.toolArguments,
    delayMs: time(trigger.delayMs, 1),
  };
const keptMode = (mode: EventsConformanceModeInput) => ({
  enabled: mode.enabled,
  eventName: mode.eventName?.trim() || undefined,
  arguments: mode.arguments,
  trigger: keptTrigger(mode.trigger),
  waitForEventMs: time(mode.waitForEventMs, 100),
});

it("loads what was saved, and saves no address or body", async () => {
  const report = await checkProperty(
    (draw) => {
      const input: EventsConformanceInput = {
        profile: draw.pick([undefined, "draft", "beta", "chatgpt"]),
        trigger: someTrigger(draw),
        waitForEventMs: draw.pick(TIMES),
      };
      const modes = (["webhook", "poll", "push"] as const).filter(() =>
        draw.choice(1),
      );
      if (modes.length) {
        input.modes = Object.fromEntries(
          modes.map((mode) => [mode, someMode(draw)]),
        );
      }
      if (draw.choice(1)) input.checkInputs = { "events-a": someMode(draw) };
      const stored = encodeStoredEventsInput(input);
      const text = JSON.stringify(stored);
      draw.note(`stored ${text}`);
      if (text.includes("hunter2")) return "keeps addresses and bodies out";
      const loaded = decodeStoredEventsInput(object(text), object);
      const want = {
        profile: input.profile,
        trigger: keptTrigger(input.trigger),
        waitForEventMs: time(input.waitForEventMs, 100),
        modes:
          input.modes &&
          Object.fromEntries(
            modes.map((mode) => [mode, keptMode(input.modes![mode]!)]),
          ),
        checkInputs: input.checkInputs && {
          "events-a": keptMode(input.checkInputs["events-a"]!),
        },
      };
      draw.note(`loaded ${JSON.stringify(loaded)}`);
      draw.note(`wanted ${JSON.stringify(want)}`);
      if (input.trigger && "url" in input.trigger) draw.saw("held a secret");
      expect(loaded).toEqual(want);
    },
    { runs: 3_000, seed: 1 },
  );
  expect(report.saw["held a secret"]).toBeGreaterThan(500);
});

it("needs a receiver for the webhook checks that call one", async () => {
  // These two send their own bad destination.
  const own = [
    "events-subscribe-rejects-http-callback",
    "events-private-callback-rejected",
  ];
  const ids = EVENTS_CHECK_CATALOG.map(({ id }) => id);
  expect(ids).toEqual(expect.arrayContaining(own));
  for (const { id, mode } of EVENTS_CHECK_CATALOG) {
    const calls = mode === "webhook" && !own.includes(id);
    expect(needsEventsReceiver([id]), id).toBe(calls);
    expect(needsEventsReceiver([...own, id]), id).toBe(calls);
  }
  expect(needsEventsReceiver([])).toBe(false);
  expect(needsEventsReceiver(["not-a-check"])).toBe(false);
});
