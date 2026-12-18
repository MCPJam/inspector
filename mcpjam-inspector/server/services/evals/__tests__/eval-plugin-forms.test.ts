import { beforeEach, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ shared: true, apps: true }));
vi.mock("../../../utils/shared-client-rollout.js", () => ({
  sharedInterfaceEnabled: async () => flags.shared,
  sharedInterfaceAppsEnabled: async () => flags.apps,
}));

import { evalPluginForms } from "../eval-plugin-forms.js";

beforeEach(() => {
  flags.shared = true;
  flags.apps = true;
});

it("takes OpenAI forms on a client without a harness, with both rollouts on", async () => {
  const host = { hostStyle: "chatgpt" };
  expect(await evalPluginForms("bearer", host)).toEqual({ host });
  expect(await evalPluginForms("bearer", undefined)).toEqual({ host: null });
});

it("leaves a harness client alone: its own proxy answers its questions", async () => {
  expect(
    await evalPluginForms("bearer", { harness: "claude-code" }),
  ).toBeUndefined();
});

it.each([
  ["the client workspace rollout", "shared"],
  ["the plugin extensions rollout", "apps"],
] as const)("stays off while %s is off", async (_, flag) => {
  flags[flag] = false;
  expect(await evalPluginForms("bearer", { hostStyle: "chatgpt" })).toBeUndefined();
});
