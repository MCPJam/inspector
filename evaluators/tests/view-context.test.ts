import { describe, expect, it } from "vitest";
import { evaluatePredicate, predicateSchema } from "../src/predicates/index";
import type { IterationTranscript, Predicate } from "../src/predicates/index";

const transcript = (
  viewContext?: IterationTranscript["viewContext"],
): IterationTranscript => ({
  toolCalls: [],
  ...(viewContext && { viewContext }),
});

const recorded: IterationTranscript["viewContext"] = [
  { promptIndex: 0, toolName: "show_map", text: "Selected: Lima, Peru" },
  {
    promptIndex: 1,
    toolName: "show_cart",
    text: "Cart: 2 items",
    truncated: true,
  },
];

const check = (
  predicate: Omit<Extract<Predicate, { type: "viewContextSent" }>, "type">,
  viewContext = recorded,
) =>
  evaluatePredicate(transcript(viewContext), {
    type: "viewContextSent",
    ...predicate,
  });

describe("viewContextSent", () => {
  it("passes when any recorded view context contains the needle, ignoring case", () => {
    const result = check({ needle: "selected: lima" });
    expect(result.passed).toBe(true);
    expect(result.reason).toBe('view context contains "selected: lima"');
  });

  it("matches case when asked to", () => {
    expect(
      check({ needle: "selected: lima", caseSensitive: true }).passed,
    ).toBe(false);
    const result = check({ needle: "Selected: Lima", caseSensitive: true });
    expect(result.passed).toBe(true);
    expect(result.reason).toBe(
      'view context contains "Selected: Lima" (case-sensitive)',
    );
  });

  it("reads only the named tool's view when toolName is set", () => {
    expect(check({ toolName: "show_map", needle: "Lima" }).passed).toBe(true);
    const result = check({ toolName: "show_cart", needle: "Lima" });
    expect(result.passed).toBe(false);
    expect(result.reason).toBe(
      'no view context from "show_cart" contains "Lima" (2 recorded, 1 from "show_cart", 1 cut short)',
    );
  });

  it("says how many entries it searched when none match", () => {
    const result = check({ needle: "Tokyo" }, [
      { toolName: "show_map", text: "Selected: Lima" },
    ]);
    expect(result.passed).toBe(false);
    expect(result.reason).toBe('no view context contains "Tokyo" (1 recorded)');
    expect(check({ needle: "Tokyo" }, []).reason).toBe(
      'no view context contains "Tokyo" (0 recorded)',
    );
  });

  it("fails closed when the run recorded no view context", () => {
    const result = evaluatePredicate(transcript(), {
      type: "viewContextSent",
      needle: "Lima",
    });
    expect(result.passed).toBe(false);
    expect(result.reason).toBe("this run recorded no view context");
  });

  it("shows the start of a long needle", () => {
    const needle = "a".repeat(1000);
    expect(check({ needle }).reason).toBe(
      `no view context contains "${"a".repeat(200)}…" (2 recorded, 1 cut short)`,
    );
  });

  it("validates the authored shape", () => {
    const parse = (value: unknown) =>
      predicateSchema.safeParse({
        type: "viewContextSent",
        ...(value as object),
      }).success;
    expect(parse({ needle: "Lima" })).toBe(true);
    expect(
      parse({
        toolName: "show_map",
        needle: "Lima",
        caseSensitive: true,
        role: "advisory",
        severity: "warn",
      }),
    ).toBe(true);
    expect(parse({ needle: "" })).toBe(false);
    expect(parse({ needle: "x".repeat(1001) })).toBe(false);
    expect(parse({ toolName: "", needle: "Lima" })).toBe(false);
  });
});
