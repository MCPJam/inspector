import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FINAL_MESSAGE_PREDICATE_KINDS } from "../src/predicates/types";

/**
 * The kinds whose `case` in `evaluatePredicate` reads the final assistant
 * message. Labels that fall through share the body that follows them.
 */
function kindsReadingFinalMessage(source: string): string[] {
  const labels = [...source.matchAll(/case "(\w+)":/g)];
  const kinds = new Set<string>();
  let group: string[] = [];
  labels.forEach((label, index) => {
    group.push(label[1]!);
    const start = label.index! + label[0].length;
    const body = source.slice(start, labels[index + 1]?.index ?? source.length);
    if (!body.trim()) return;
    if (/finalAssistantMessage|resolveFinalMessage/.test(body)) {
      for (const kind of group) kinds.add(kind);
    }
    group = [];
  });
  return [...kinds].sort();
}

describe("FINAL_MESSAGE_PREDICATE_KINDS", () => {
  it("lists exactly the predicates whose evaluator reads the model's reply", () => {
    const source = readFileSync(
      new URL("../src/predicates/evaluate.ts", import.meta.url),
      "utf8"
    );
    expect([...FINAL_MESSAGE_PREDICATE_KINDS].sort()).toEqual(
      kindsReadingFinalMessage(source)
    );
  });
});
