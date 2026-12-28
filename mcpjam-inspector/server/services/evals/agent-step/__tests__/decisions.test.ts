import { expect, it, vi } from "vitest";
import { createAgentStepDecider } from "../decisions";

it.each([0, 64])(
  "allows 70 Eval approvals after %i unsupported requests",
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
    const replies = 70;
    for (let i = 0; i < replies; i++) {
      expect(
        await decider.approve({
          toolName: "lookup",
          serverId: "fixture",
          invocationId: String(i),
          input: {},
        }),
      ).toBe(true);
    }
    expect(choose).toHaveBeenCalledTimes(replies);
  },
);
