import { beforeEach, expect, it, vi } from "vitest";
import { runEventsConformance } from "@mcpjam/sdk";
import {
  eventsConformanceBodySchema,
  executeHostedEventsConformance,
  pushOnlyChecks,
  pushOnlyRuleChecks,
  requiresInbox,
  resolveSelectedCheckIds,
} from "../conformance-events.js";

const { catalog } = vi.hoisted(() => {
  const plain = {
    title: "",
    pushOnly: false,
    needsReceiver: false,
    usesReceiver: false,
    usesTrigger: false,
  };
  return {
    catalog: [
      { ...plain, id: "events-1", modes: ["push"], pushOnly: true },
      { ...plain, id: "events-2", modes: ["poll", "push"] },
      { ...plain, id: "events-3", modes: ["webhook"], usesReceiver: true },
    ],
  };
});
vi.mock("@mcpjam/sdk/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mcpjam/sdk/browser")>()),
  EVENTS_RULE_CHECK_CATALOG: catalog,
}));
vi.mock("@mcpjam/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mcpjam/sdk")>()),
  EVENTS_RULE_CHECK_CATALOG: catalog,
  EVENTS_RULE_CHECK_IDS: catalog.map(({ id }) => id),
  MCPClientManager: class {
    connectToServer = async () => undefined;
    disconnectAllServers = async () => undefined;
    getNegotiatedProtocolVersion = () => "2026-07-28";
  },
  runEventsConformance: vi.fn(async () => ({ checks: [] })),
}));

beforeEach(() => vi.mocked(runEventsConformance).mockClear());

const parse = (body: object) => eventsConformanceBodySchema.parse(body);

it("takes rule check ids next to the original ones, and nothing else", () => {
  expect(parse({ checkIds: ["events-2"] }).checkIds).toEqual(["events-2"]);
  expect(parse({ checkIds: ["events-list-shape"] }).checkIds).toHaveLength(1);
  expect(
    eventsConformanceBodySchema.safeParse({ checkIds: ["events-99"] }).success,
  ).toBe(false);
});

it("reads delivery modes as the rule checks that can use one of them", () => {
  expect(resolveSelectedCheckIds(parse({ modes: ["poll"] }))).toEqual([
    "events-2",
  ]);
  expect(resolveSelectedCheckIds(parse({}))).toBeUndefined();
});

it("reads push as the push-only checks too, once their flag is on", () => {
  const push = parse({ modes: ["push"] });
  expect(resolveSelectedCheckIds(push)).toEqual(["events-2"]);
  expect(resolveSelectedCheckIds(push, false)).toEqual(["events-2"]);
  expect(resolveSelectedCheckIds(push, true)).toEqual(["events-1", "events-2"]);
  // A run that names its checks is not rewritten: the route refuses it.
  expect(
    resolveSelectedCheckIds(parse({ checkIds: ["events-1"] }), false),
  ).toEqual(["events-1"]);
});

it("opens an inbox only for a check that reads webhooks", () => {
  expect(requiresInbox(parse({}))).toBe(true);
  expect(requiresInbox(parse({ checkIds: ["events-1"] }))).toBe(false);
  // A rule check picks its own event, so it needs no input to run.
  expect(
    requiresInbox(parse({ checkIds: ["events-3"], checkInputs: {} })),
  ).toBe(true);
  // An original check without an event never runs.
  expect(
    requiresInbox(
      parse({ checkIds: ["events-delivery-signature"], checkInputs: {} }),
    ),
  ).toBe(false);
});

it("names the checks that only read a push stream", () => {
  expect(
    pushOnlyChecks(["events-1", "events-2", "events-push-delivery"]),
  ).toEqual(["events-1", "events-push-delivery"]);
  // The new flag gates only the rule checks among them.
  expect(
    pushOnlyRuleChecks(["events-1", "events-2", "events-push-delivery"]),
  ).toEqual(["events-1"]);
  expect(pushOnlyRuleChecks()).toEqual([]);
});

it.each([
  [undefined, true],
  [["events-2"], true],
  [["events-list-shape"], false],
])(
  "runs checks %j from one set, without push when hosted",
  async (ids, rule) => {
    await executeHostedEventsConformance({
      serverConfig: { url: "https://test.example/mcp" },
      body: parse({ checkIds: ids }),
      triggerFetch: fetch,
    });
    expect(vi.mocked(runEventsConformance).mock.lastCall?.[0]).toMatchObject({
      ruleChecks: rule,
      pushChecks: false,
      deliveryModes: ["poll", "webhook"],
    });
  },
);
