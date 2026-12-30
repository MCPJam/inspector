/**
 * Events rule checks made up for tests of the picker, so these tests do not
 * change when a real check does. Use it like this:
 *
 *   vi.mock("@mcpjam/sdk/browser", async (importOriginal) => ({
 *     ...(await importOriginal<typeof import("@mcpjam/sdk/browser")>()),
 *     EVENTS_RULE_CHECK_CATALOG: (await import("@/test/mocks/events-rule-checks"))
 *       .eventsRuleCatalog,
 *   }));
 */
import type { EVENTS_RULE_CHECK_CATALOG } from "@mcpjam/sdk/browser";

const plain = {
  pushOnly: false,
  pushOrShould: false,
  needsReceiver: false,
  usesReceiver: false,
  usesTrigger: false,
  namesOffLimits: false,
  takesReplayLimit: false,
};

export const eventsRuleCatalog: typeof EVENTS_RULE_CHECK_CATALOG = [
  {
    ...plain,
    id: "events-1",
    title: "Reads a stream",
    modes: ["push"],
    pushOnly: true,
    pushOrShould: true,
  },
  {
    ...plain,
    id: "events-2",
    title: "Reads every mode",
    modes: ["poll", "push", "webhook"],
    usesReceiver: true,
  },
  {
    ...plain,
    id: "events-3",
    title: "Polls for an event",
    description: "The event must happen during the check.",
    modes: ["poll"],
    usesTrigger: true,
    takesReplayLimit: true,
  },
  {
    ...plain,
    id: "events-4",
    title: "Waits for a webhook",
    modes: ["webhook"],
    needsReceiver: true,
    usesReceiver: true,
    usesTrigger: true,
  },
  {
    ...plain,
    id: "events-5",
    title: "Sends a bad subscription",
    modes: ["webhook"],
  },
  {
    ...plain,
    id: "events-6",
    title: "Asks for what is off limits",
    modes: ["webhook"],
    namesOffLimits: true,
  },
  {
    ...plain,
    id: "events-7",
    title: "Reads a SHOULD rule",
    modes: ["webhook"],
    pushOrShould: true,
  },
];
