import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import { formatPersonaToolObservations } from "../persona-tool-observations";

describe("formatPersonaToolObservations", () => {
  it("keeps the eight latest distinct tool results in turn order", () => {
    const preparation: ModelMessage = {
      role: "tool",
      content: Array.from({ length: 8 }, (_, index) => ({
        type: "tool-result",
        toolCallId: `prep-${index}`,
        toolName: `prepare-${index}`,
        output: { type: "text", value: "ready" },
      })),
    };
    const receipt: ModelMessage = {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "write",
          toolName: "record_marker",
          output: { type: "text", value: "receipt" },
        },
      ],
    };

    const lines = formatPersonaToolObservations([
      preparation,
      receipt,
      receipt,
    ]).split("\n");
    expect(lines).toHaveLength(9);
    expect(lines[0]).toBe("Earlier tool results omitted.");
    expect(lines[1]).toContain("prepare-1");
    expect(lines.at(-1)).toContain('Tool "record_marker" — success: "receipt"');
    expect(lines.join("\n")).not.toContain("prepare-0");
  });
});
