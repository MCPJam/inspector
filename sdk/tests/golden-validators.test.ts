import { describe, expect, it } from "vitest";
import * as validators from "../src/validators.js";
import { checkGolden } from "./golden/golden.js";

type Input = { fn: keyof typeof validators; args: unknown[] };

/** The same named predicates as python/tests/test_validators.py. */
const PREDICATES: Record<string, (value: unknown) => boolean> = {
  isString: (value) => typeof value === "string",
  isPositive: (value) => typeof value === "number" && value > 0,
  isTrue: (value) => value === true,
};

function call({ fn, args }: Input): boolean {
  if (fn === "matchToolArgumentWith") {
    const [toolName, argKey, predicate, toolCalls] = args as Parameters<
      typeof validators.matchToolArgumentWith
    >;
    return validators.matchToolArgumentWith(
      toolName,
      argKey,
      PREDICATES[String(predicate)],
      toolCalls
    );
  }
  const validator = validators[fn] as (...values: unknown[]) => boolean;
  return validator(...args);
}

// python/src/mcpjam/validators.py ports these; its test reads the same fixture.
describe("validators golden fixture", () => {
  it.each(checkGolden<Input, boolean>("validators", call))(
    "$name",
    ({ expected, actual }) => {
      expect(actual).toBe(expected);
    }
  );
});
