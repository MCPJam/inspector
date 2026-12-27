import { checkProperty } from "@mcpjam/testing/property";
import { clipText } from "../src/clip-text";
import { evaluatePredicate } from "../src/predicates/evaluate";
import {
  MAX_TOOL_RESULT_TEXT_CHARS,
  buildIterationTranscript,
} from "../src/predicates/transcript";

const HALF = /\p{Surrogate}/u;

it("keeps as much text as fits, and never half a character", async () => {
  const report = await checkProperty(
    (draw) => {
      const text = draw
        .list(8, () => draw.pick(["a", "é", "中", "😀"]))
        .join("");
      const max = draw.choice(10);
      const clipped = clipText(text, max);
      draw.note(`${text} to ${max}: ${clipped}`);
      if (!text.startsWith(clipped)) return "it is the start of the text";
      if (HALF.test(clipped)) return "half a character";
      const next = String.fromCodePoint(text.codePointAt(clipped.length) ?? 97);
      if (clipped.length > max) return "too long";
      if (clipped !== text && clipped.length + next.length <= max)
        return "it cut too early";
      if (clipped.length === max - 1 && clipped !== text)
        draw.saw("moved the cut");
    },
    { runs: 3_000, seed: 1 },
  );
  expect(report.saw["moved the cut"]).toBeGreaterThan(100);
});

it("gives a check's reason in whole characters, wherever the cut falls", () => {
  for (let before = 0; before < 4; before++) {
    const needle = "a".repeat(before) + "😀".repeat(2_000);
    const { reason } = evaluatePredicate(
      { toolCalls: [], finalAssistantMessage: "no" },
      { type: "responseContains", needle },
    );
    expect(reason).toContain("chars)");
    expect(reason).not.toMatch(HALF);
  }
});

it("stores a long tool result in whole characters", () => {
  const long = "a" + "😀".repeat(MAX_TOOL_RESULT_TEXT_CHARS);
  const { toolResults } = buildIterationTranscript({
    toolCalls: [],
    toolResults: [
      {
        toolName: "search",
        text: long,
        size: {
          bytes: long.length,
          basis: "model_visible_output",
          complete: true,
        },
      },
    ],
  });
  expect(toolResults?.[0]).toMatchObject({ truncated: true });
  expect(toolResults?.[0]?.text).not.toMatch(HALF);
});
