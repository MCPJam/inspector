import { expect, vi } from "vitest";
import type { JourneySlot } from "../journey-dispatch.js";

type RequestBody = {
  messages: string;
  evalAttempt: JourneySlot;
  tools: { name: string }[];
  model: string;
};

export async function ordersStream() {
  const { runAssistantTurn } = await vi.importActual<
    typeof import("../../../utils/assistant-turn.js")
  >("../../../utils/assistant-turn.js");
  const bodies: RequestBody[] = [];
  const name = "orders/order-lookup";
  const steps = [
    { toolName: "loadSkill", input: { name } },
    "O-104: Packed",
    "Which routing code? <END_SESSION>",
    { toolName: "readSkillFile", input: { name, path: "routing.md" } },
    "Done",
  ];
  return {
    run: runAssistantTurn,
    reply(body: RequestBody, order: string[]) {
      const index = bodies.length;
      bodies.push(body);
      const step = steps[index];
      if (!step) throw new Error("Unexpected model step");
      if (index === 0) order.push("fixed");
      if (index === 2) order.push("persona");
      if (index === 3) order.push("simulation");
      const events =
        typeof step === "string"
          ? [
              { type: "text-start", id: "a" },
              { type: "text-delta", id: "a", delta: step },
              { type: "text-end", id: "a" },
            ]
          : [
              {
                type: "tool-input-available",
                toolCallId: "call-" + index,
                ...step,
              },
            ];
      const finish = {
        type: "finish",
        finishReason: "stop",
        totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      };
      return new Response(
        [...events, finish]
          .map((event) => "data: " + JSON.stringify(event) + "\n\n")
          .join("") + "data: [DONE]\n\n",
        { headers: { "Content-Type": "text/event-stream" } },
      );
    },
    verify(marker: string) {
      expect(bodies).toHaveLength(5);
      expect(
        bodies.map(({ evalAttempt }) => [evalAttempt.phase, evalAttempt.step]),
      ).toEqual([
        ["fixed", 0],
        ["fixed", 1],
        ["simulation", 0],
        ["simulation", 1],
        ["simulation", 2],
      ]);
      for (const [i, body] of bodies.entries()) {
        expect(body).toMatchObject({
          mode: "stream",
          sourceType: "eval",
          projectId: "project",
          model: i === 2 ? "openai/gpt-5.6-luna" : "openai/gpt-5-mini",
          evalRunId: "run",
          evalIterationId: "iteration",
          maxOutputTokens: i === 2 ? 128 : 512,
          evalAttempt: {
            runId: "run",
            iterationId: "iteration",
            requestKey: "request",
            planHash: "plan",
            cellIndex: 0,
            turn: 0,
          },
        });
        expect(body).not.toHaveProperty("rail");
      }
      expect(bodies[2].tools).toEqual([]);
      expect(bodies[2].messages).not.toContain("loadSkill");
      for (const i of [0, 3]) {
        const call = steps[i];
        if (typeof call === "string") throw new Error("Expected tool call");
        const pair = { toolName: call.toolName, toolCallId: "call-" + i };
        const messages = JSON.parse(bodies[i + 1].messages);
        expect(messages.slice(-2)).toEqual([
          {
            role: "assistant",
            content: [{ ...pair, type: "tool-call", input: call.input }],
          },
          {
            role: "tool",
            content: [
              {
                ...pair,
                type: "tool-result",
                result: messages.at(-1).content[0].output.value,
                output: {
                  type: "text",
                  value: expect.stringContaining(
                    i === 0 ? "get_order" : marker,
                  ),
                },
              },
            ],
          },
        ]);
      }
      expect(JSON.parse(bodies[4].messages).slice(1, 3)).toEqual(
        JSON.parse(bodies[1].messages).slice(-2),
      );
    },
  };
}
