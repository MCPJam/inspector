import { expect, test } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { buildPromptGroups } from "../trace-timeline";

type Tree = ReturnType<typeof buildPromptGroups>[number]["roots"];

const CATEGORIES = [
  "step",
  "llm",
  "tool",
  "error",
  "connection",
  "discovery",
] as const;

/** Any spans a recorder can write, in any order; `parent` picks who may own whom. */
function drawSpans(draw: Draw, parent: (at: number) => string | undefined) {
  return Array.from({ length: 1 + draw.choice(6) }, (_, at): EvalTraceSpan => {
    const startMs = draw.choice(3);
    return {
      id: `span-${at}`,
      name: draw.pick(["a", "b"]),
      category: draw.pick(CATEGORIES),
      startMs,
      endMs: startMs + draw.choice(3),
      parentId: parent(at),
      promptIndex: draw.pick([undefined, 0, 2, 10]),
      messageStartIndex: draw.pick([undefined, 0, 4]),
      messageEndIndex: draw.pick([undefined, 5, 2]),
    };
  });
}

const flat = (nodes: Tree): EvalTraceSpan[] =>
  nodes.flatMap(({ span, children }) => [span, ...flat(children)]);

const order = ({ startMs, category, endMs, name }: EvalTraceSpan) =>
  JSON.stringify([startMs, category, endMs, name]);

test("every span is drawn once, under its parent, in its own turn", async () => {
  const report = await checkProperty(
    (draw) => {
      const spans = drawSpans(draw, (at) =>
        draw.pick([
          undefined,
          "span-gone",
          at > 0 ? `span-${draw.choice(at - 1)}` : undefined,
        ]),
      );
      const given = JSON.stringify(spans);
      draw.note(given);
      const groups = buildPromptGroups(spans);
      if (JSON.stringify(spans) !== given) return "changed its input";

      const turnOf = (span: EvalTraceSpan) => span.promptIndex ?? 0;
      const turns = [...new Set(spans.map(turnOf))].sort((a, b) => a - b);
      if (groups.map((group) => group.promptIndex).join() !== turns.join()) {
        return "wrong turns";
      }
      for (const group of groups) {
        const own = spans.filter((span) => turnOf(span) === group.promptIndex);
        const drawn = flat(group.roots);
        if (
          drawn.length !== own.length ||
          own.some((span) => !drawn.includes(span))
        ) {
          return "a span is missing or drawn twice";
        }
        const known = new Set(own.map((span) => span.id));
        const visit = (nodes: Tree, parentId?: string): string | undefined => {
          const starts = nodes.map(({ span }) => span.startMs);
          if (starts.some((at, index) => at < (starts[index - 1] ?? 0))) {
            return "siblings out of order";
          }
          for (const { span, children } of nodes) {
            const owner = known.has(span.parentId ?? "")
              ? span.parentId
              : undefined;
            if (owner !== parentId) return "under the wrong parent";
            if (owner) draw.saw("nested");
            const broke = visit(children, span.id);
            if (broke) return broke;
          }
        };
        const broke = visit(group.roots);
        if (broke) return broke;

        const range = own.flatMap((span) =>
          [span.messageStartIndex, span.messageEndIndex].filter(
            (index) => index !== undefined,
          ),
        );
        const expected = {
          label: `Prompt ${group.promptIndex + 1}`,
          spans: own,
          startMs: Math.min(...own.map((span) => span.startMs)),
          endMs: Math.max(...own.map((span) => span.endMs)),
          messageStartIndex: range.length > 0 ? Math.min(...range) : undefined,
          messageEndIndex: range.length > 0 ? Math.max(...range) : undefined,
          counts: Object.fromEntries(
            CATEGORIES.map((category) => [
              category,
              own.filter((span) => span.category === category).length,
            ]),
          ),
        };
        for (const [field, value] of Object.entries(expected)) {
          const got = Object.entries(group).find(
            ([name]) => name === field,
          )?.[1];
          if (JSON.stringify(got) !== JSON.stringify(value))
            return `wrong ${field}`;
        }
      }
      if (groups.length > 1) draw.saw("several turns");
    },
    { runs: 3000, seed: 71 },
  );
  expect(report.saw.nested).toBeGreaterThan(300);
  expect(report.saw["several turns"]).toBeGreaterThan(300);
});

test("the order spans were recorded in does not change the drawing", async () => {
  await checkProperty(
    (draw) => {
      const spans = drawSpans(draw, (at) =>
        at > 0 ? draw.pick([undefined, "span-0"]) : undefined,
      );
      // Spans that tie on everything may be drawn either way round.
      if (new Set(spans.map(order)).size < spans.length) draw.skip();
      const left = [...spans];
      const shuffled = spans.map(
        () => left.splice(draw.choice(left.length - 1), 1)[0]!,
      );
      const drawing = (input: EvalTraceSpan[]) =>
        JSON.stringify(buildPromptGroups(input).map((group) => group.roots));
      draw.note(JSON.stringify(shuffled));
      if (drawing(spans) !== drawing(shuffled)) return "the drawing changed";
    },
    { runs: 2000, seed: 72 },
  );
});

const step = (id: string, name: string, startMs: number): EvalTraceSpan => ({
  id,
  name,
  category: "tool",
  promptIndex: 0,
  startMs,
  endMs: startMs + 1,
});
const names = (spans: EvalTraceSpan[]) =>
  buildPromptGroups(spans).flatMap((group) =>
    flat(group.roots).map((span) => span.name),
  );

test("two spans with their own ids are both drawn", () => {
  expect(names([step("a", "first", 0), step("b", "second", 5)])).toEqual([
    "first",
    "second",
  ]);
});

// Known failure (PP-447): the second is drawn twice and the first is lost.
// chat-ui holds a second copy of this function, so fix both together.
test.fails("two spans that share an id are both drawn", () => {
  expect(names([step("a", "first", 0), step("a", "second", 5)])).toEqual([
    "first",
    "second",
  ]);
});
