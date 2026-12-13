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

  it("labels a sandbox bash nonzero exit before truncating its output", () => {
    const value = { stdout: "x".repeat(800), stderr: "", exitCode: 7 };
    const observations = formatPersonaToolObservations([
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "failed-command",
            toolName: "bash",
            output: { type: "json", value },
          },
          {
            type: "tool-result",
            toolCallId: "successful-command",
            toolName: "bash",
            output: { type: "json", value: { ...value, exitCode: 0 } },
          },
          {
            type: "tool-result",
            toolCallId: "different-tool",
            toolName: "read_process_metadata",
            output: { type: "json", value },
          },
        ],
      },
    ]);

    const [failed, succeeded, unrelated] = observations.split("\n");
    expect(failed).toMatch(/^Tool "bash" — failure: .*…$/);
    expect(succeeded).toMatch(/^Tool "bash" — success:/);
    expect(unrelated).toMatch(/^Tool "read_process_metadata" — success:/);
  });
});
