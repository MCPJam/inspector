import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import type { TestStep } from "@/shared/steps";
import { buildSpecPreviewTrace } from "../compare-playground-helpers";

const TOOLS = ["search", "create_view", "delete"];

/** One step of a case, with what the preview shows for it. */
function drawStep(
  draw: Draw,
  id: string,
): { step: TestStep; opensTurn: boolean; says?: string; calls?: string } {
  const toolName = draw.pick(TOOLS);
  switch (draw.pick(["prompt", "pinned call", "expected call", "other"])) {
    case "prompt": {
      const prompt = draw.pick(["", "  ", ` ask ${id} `]);
      return {
        step: { id, kind: "prompt", prompt },
        opensTurn: true,
        ...(prompt.trim() ? { says: prompt } : {}),
      };
    }
    case "pinned call":
      return {
        step: {
          id,
          kind: "toolCall",
          serverName: "srv",
          toolName,
          arguments: { id },
        },
        opensTurn: true,
        calls: `${toolName} {"id":"${id}"}`,
      };
    case "expected call":
      return {
        step: {
          id,
          kind: "assert",
          assertion: {
            type: "toolCalledWith",
            toolName,
            args: { args: { id }, argumentMatching: "partial" },
          },
        },
        opensTurn: false,
        calls: `${toolName} {"id":"${id}"}`,
      };
    default:
      return {
        step: draw.pick<TestStep>([
          { id, kind: "assert", assertion: { type: "noToolErrors" } },
          {
            id,
            kind: "interact",
            toolName,
            action: { kind: "click", target: { text: "Save" } },
          },
        ]),
        opensTurn: false,
      };
  }
}

it("the preview shows each prompt, then the calls its turn expects", async () => {
  const report = await checkProperty(
    (draw) => {
      const drawn = Array.from({ length: draw.choice(6) }, (_, index) =>
        drawStep(draw, String(index)),
      );
      draw.note(JSON.stringify(drawn.map(({ step }) => step)));
      const messages =
        buildSpecPreviewTrace(drawn.map(({ step }) => step))?.messages ?? null;

      const lines = drawn.flatMap(({ says, calls }) =>
        says ? [`user: ${says}`] : calls ? [`call: ${calls}`] : [],
      );
      if (lines.length === 0) {
        return messages === null ? undefined : "a preview with nothing in it";
      }
      if (!messages) return "no preview";

      const ids: string[] = [];
      const shown = messages.flatMap(({ role, content }) =>
        typeof content === "string"
          ? [`${role}: ${content}`]
          : (content ?? []).flatMap((part) => {
              if (part.type !== "tool-call") return [`a ${part.type}`];
              ids.push(String(part.toolCallId));
              return [`call: ${part.toolName} ${JSON.stringify(part.input)}`];
            }),
      );
      if (shown.join("\n") !== lines.join("\n")) return "steps were changed";
      if (new Set(ids).size !== ids.length) return "two calls share an id";

      // A turn's calls sit in one message, and no message spans two turns.
      const turns = new Set<number>();
      let turn = 0;
      for (const { opensTurn, calls } of drawn) {
        if (opensTurn) turn += 1;
        if (calls) turns.add(turn);
      }
      const replies = messages.filter(({ role }) => role === "assistant");
      if (replies.length !== turns.size) return "a turn's calls were split";
      if (ids.length > replies.length) draw.saw("several calls in a turn");
      if (replies.length > 1) draw.saw("several turns with calls");
    },
    { runs: 3000, seed: 171 },
  );
  expect(report.saw["several calls in a turn"]).toBeGreaterThan(500);
  expect(report.saw["several turns with calls"]).toBeGreaterThan(500);
});
