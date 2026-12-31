import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import {
  buildEventsModeTargets,
  defaultModeDraft,
  extractServerDeliveryModes,
  initialModesFromInput,
  resolveCompatibleDeliveryModes,
  savedCheckDraft,
  type ModeDraft,
} from "../events-conformance-draft";

const MODES = ["webhook", "poll", "push"] as const;
const SECRET = "hunter2";
const JSON_TEXT = ["", ' {"id":1} ', "{}", "[1]", "{", "null"];
const TIMES = [
  "",
  "250",
  " 5000 ",
  "300000",
  "100",
  "0",
  "99",
  "300001",
  "-1",
  "1.5",
  "soon",
];

const someDraft = (draw: Draw): ModeDraft => ({
  enabled: draw.pick([true, false]),
  eventName: draw.pick(["order.created", "", " padded "]),
  argumentsJson: draw.pick(JSON_TEXT),
  triggerKind: draw.pick(["tool", "wait", "url"] as const),
  triggerToolName: draw.pick(["publish", " ", ""]),
  triggerToolArgsJson: draw.pick(JSON_TEXT),
  triggerUrl: draw.pick([`https://hooks.test/in?t=${SECRET}`, "ftp://x", ""]),
  triggerUrlBodyJson: draw.pick([`{"key":"${SECRET}"}`, "", "["]),
  triggerHeaders: [
    { id: "1", key: draw.pick(["Authorization", " "]), value: SECRET },
  ],
  triggerDelayMs: draw.pick(TIMES),
  waitForEventMs: draw.pick(TIMES),
});

it("runs a saved check as it was typed, and saves no address, body or header", async () => {
  const report = await checkProperty(
    (draw) => {
      const mode = draw.pick(MODES);
      const typed = someDraft(draw);
      const saved = savedCheckDraft(mode, typed);
      const loaded = defaultModeDraft(true, saved, undefined, undefined);
      draw.note(`${JSON.stringify(typed)} saved as ${JSON.stringify(saved)}`);
      if (JSON.stringify(saved).includes(SECRET))
        return "saves no address, body or header";

      const run = (draft: ModeDraft) =>
        buildEventsModeTargets({
          activeModes: [mode],
          modes: { ...initialModesFromInput(false, undefined), [mode]: draft },
        });
      const before = run(typed);
      const kind = typed.triggerKind;
      const notAnObject = (text: string) =>
        ["[1]", "{", "null", "["].includes(text);
      const badDelay = ["300001", "-1", "1.5", "soon"].includes(
        typed.triggerDelayMs,
      );
      const wrong =
        notAnObject(typed.argumentsJson) ||
        ["0", "99", "300001", "-1", "1.5", "soon"].includes(
          typed.waitForEventMs,
        ) ||
        (kind !== "wait" && badDelay) ||
        (kind === "tool" &&
          (!typed.triggerToolName.trim() ||
            notAnObject(typed.triggerToolArgsJson))) ||
        (kind === "url" &&
          (!typed.triggerUrl.startsWith("https:") ||
            notAnObject(typed.triggerUrlBodyJson)));
      if (before.ok === wrong)
        return "stops for a value it cannot use, and only then";
      if (!before.ok) return void draw.saw("refused");
      const target = before.targets[mode]!;
      const wait = target.waitForEventMs;
      const sends = (value: unknown, text: string) =>
        JSON.stringify(value ?? "") === (text.trim() || '""');
      if (!sends(target.arguments, typed.argumentsJson))
        return "subscribes with what was typed";
      if (
        target.trigger?.kind === "tool" &&
        !sends(target.trigger.arguments, typed.triggerToolArgsJson)
      ) {
        return "calls the tool with what was typed";
      }
      if (wait !== undefined && (wait < 100 || wait > 300_000))
        return "waits a sane time";
      if (before.maxWaitMs < (wait ?? 0))
        return "waits as long as its slowest check";
      if (target.trigger?.kind === "url") {
        const { url, headers, body, delayMs } = target.trigger;
        draw.saw("posts");
        if (url !== typed.triggerUrl) return "posts to the address typed";
        const named = Boolean(typed.triggerHeaders[0]!.key.trim());
        if (headers?.Authorization !== (named ? SECRET : undefined))
          return "sends each named header";
        if (!named && headers) return "sends no header without a name";
        if (!sends(body, typed.triggerUrlBodyJson))
          return "sends the body typed";
        if (delayMs !== (Number(typed.triggerDelayMs) || undefined))
          return "waits as long as was typed";
        const again = run(loaded);
        return again.ok && "a POST with no address does not run";
      }
      // An empty wait loads as the default, so only a typed one is compared.
      const after = run(
        wait === undefined ? { ...loaded, waitForEventMs: "" } : loaded,
      );
      draw.saw("ran");
      return (
        JSON.stringify(after) !== JSON.stringify(before) &&
        "runs the same after a reload"
      );
    },
    { runs: 10_000, seed: 1 },
  );
  expect(report.saw.ran).toBeGreaterThan(300);
  expect(report.saw.refused).toBeGreaterThan(300);
  expect(report.saw.posts).toBeGreaterThan(100);
});

it("offers a delivery mode only where the runtime, the profile and the server all have it", async () => {
  await checkProperty(
    (draw) => {
      const hosted = draw.pick([true, false]);
      const profile = draw.pick(["draft", "beta", "chatgpt"] as const);
      const listed = MODES.filter(() => draw.choice(1) === 1);
      const claimed = MODES.filter(() => draw.choice(1) === 1);
      const serverModes = extractServerDeliveryModes({
        // Named by an event, twice and in any order; else by the capability.
        events: [
          { delivery: [...listed].reverse() },
          {},
          { delivery: [...listed, "smoke"] },
        ],
        support: {
          capability: {
            [draw.pick(["delivery", "deliveryModes"])]: [...claimed, 7],
          },
        },
      });
      const known = listed.length > 0 ? listed : claimed;
      if (String(serverModes) !== String(known))
        return `the server has ${known}`;

      const modes = resolveCompatibleDeliveryModes({
        hosted,
        profile,
        serverModes: draw.pick([serverModes, null]),
      });
      const open = resolveCompatibleDeliveryModes({
        hosted,
        profile,
        serverModes,
      });
      draw.note(`${hosted ? "hosted" : "local"} ${profile} ${known}: ${open}`);
      const want = MODES.filter(
        (mode) =>
          (mode !== "push" || !hosted) &&
          (mode === "webhook" || profile !== "chatgpt") &&
          (known.length === 0 || known.includes(mode)),
      );
      if (String(open) !== String(want)) return `offers ${want}`;
      return (
        open.some((mode) => !modes.includes(mode)) &&
        "knowing the server never adds a mode"
      );
    },
    { everyCase: true, maxCases: 2_000 },
  );
});

it("starts with every mode on but push when hosted, and leaves a person a minute to act", () => {
  for (const hosted of [true, false]) {
    const { webhook, poll, push } = initialModesFromInput(hosted, undefined);
    expect([webhook.enabled, poll.enabled, push.enabled]).toEqual([
      true,
      true,
      !hosted,
    ]);
    expect(
      [webhook, poll, push].map((mode) => [
        mode.triggerKind,
        mode.waitForEventMs,
      ]),
    ).toEqual(Array(3).fill(["wait", "60000"]));
  }
  const tool = {
    enabled: true,
    trigger: { kind: "tool" as const, toolName: "publish" },
  };
  expect(
    defaultModeDraft(true, tool, undefined, undefined).waitForEventMs,
  ).toBe("5000");
});
