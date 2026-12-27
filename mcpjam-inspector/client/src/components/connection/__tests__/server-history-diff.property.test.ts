/**
 * Comparing two versions of a text shows every line that changed and no other
 * as changed, and hides only lines that are the same. A person reads this to
 * see what a server changed.
 */
import { expect, it } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { diffFieldValues, type DiffLine } from "../server-history-diff";

const WORDS = ["list", "of", "markets", "", " ", "\t", "é"];

function text(draw: Draw): string {
  const lines: string[] = [];
  for (let left = draw.choice(20); left > 0; left--)
    lines.push(draw.list(4, () => draw.pick(WORDS)).join(" "));
  return lines.join("\n") + draw.pick(["", "\n"]);
}

/** The next version: some lines gone, some new, some with one more word. */
function edit(draw: Draw, before: string): string {
  return before
    .split("\n")
    .flatMap((line) => {
      const change = draw.choice(19);
      if (change === 17) return [];
      if (change === 18) return [line, draw.pick(WORDS)];
      return change === 19 ? [`${line} ${draw.pick(WORDS)}`] : [line];
    })
    .join("\n");
}

/** Lines as a reader counts them: a final newline doesn't start another. */
const linesOf = (value: string) =>
  value === "" ? [] : value.replace(/\n$/, "").split("\n");

type Changed = Extract<DiffLine, { kind: "removed" | "added" }>;
const read = (line: Changed) => line.segments.map((part) => part.text).join("");
const unmarked = (line: Changed) =>
  line.segments.map((part) => (part.changed ? "" : part.text)).join("");
const isMarked = (line: Changed) => line.segments.some((part) => part.changed);

it("shows every change between two texts and nothing else", async () => {
  const report = await checkProperty(
    (draw) => {
      const before = text(draw);
      const after = edit(draw, before);
      draw.note(`before: ${JSON.stringify(before)}`);
      draw.note(`after:  ${JSON.stringify(after)}`);
      const diff = diffFieldValues(before, after, "text");
      if (diff.kind !== "lines") return "a text is compared line by line";

      const was = linesOf(before);
      const is = linesOf(after);
      const same = JSON.stringify(was) === JSON.stringify(is);
      if (same !== !diff.lines.length) return "it is empty if nothing changed";
      if (same) return undefined;

      let block: Changed[] = [];
      const wrongBlock = () => {
        const removed = block.filter((line) => line.kind === "removed");
        const added = block.filter((line) => line.kind === "added");
        block = [];
        const kept = removed.map(read);
        if (added.some((line) => kept.includes(read(line))))
          return "a line that stayed isn't shown as changed";
        for (const [index, line] of removed.entries()) {
          const other = added[index];
          if (!other || !(isMarked(line) || isMarked(other))) continue;
          draw.saw("words marked");
          if (unmarked(line) !== unmarked(other))
            return "a word that isn't marked is in both";
        }
        return undefined;
      };

      // Take each row off the texts it stands for. Nothing may be left.
      for (const row of diff.lines) {
        if (row.kind === "removed" || row.kind === "added") {
          block.push(row);
          const side = row.kind === "removed" ? was : is;
          if (side.shift() !== read(row))
            return "a changed line is word for word";
          continue;
        }
        const broken = wrongBlock();
        if (broken) return broken;
        const count = row.kind === "gap" ? row.count : 1;
        const left = was.splice(0, count);
        const right = is.splice(0, count);
        if (JSON.stringify(left) !== JSON.stringify(right))
          return "only lines that stayed are unmarked or hidden";
        if (row.kind === "context" && left[0] !== row.text)
          return "a line that stayed is word for word";
        if (row.kind === "gap") {
          draw.saw("lines hidden");
          if (left.length !== count) return "it hides as many as it says";
        }
      }
      if (was.length || is.length) return "no line is left out";
      return wrongBlock();
    },
    { runs: 5_000, seed: 20261235 },
  );
  expect(report.saw["lines hidden"]).toBeGreaterThan(300);
  expect(report.saw["words marked"]).toBeGreaterThan(300);
});
