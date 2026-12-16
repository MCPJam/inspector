import { expect, it, vi } from "vitest";
import { createAgentStepDecider } from "../decisions";

it.each([0, 64])(
  "keeps Eval step budgets after %i unsupported requests",
  async (unsupported) => {
    const signal = new AbortController().signal;
    const choose = vi.fn().mockResolvedValue('{"action":"approve"}');
    const decider = createAgentStepDecider({
      canApprove: true,
      choose,
      signal: () => signal,
    });
    for (let i = 0; i < unsupported; i++) {
      await decider.answer({ message: "x".repeat(2001), schema: {} });
    }
    const replies = unsupported ? 0 : 20;
    for (let i = 0; i <= replies; i++) {
      expect(
        await decider.approve({
          toolName: "lookup",
          serverId: "fixture",
          invocationId: String(i),
          input: {},
        }),
      ).toBe(i < replies);
    }
    expect(choose).toHaveBeenCalledTimes(replies);
  },
);
