import { describe, expect, it } from "vitest";
import {
  failsOnToolError,
  withFailOnToolError,
  withToolCheck,
} from "../tool-error-policy";

describe("failsOnToolError", () => {
  it("uses the frozen tool role over either legacy setting", () => {
    expect(
      failsOnToolError(undefined, {
        goalCompletion: { role: "required" },
        toolExecution: { role: "advisory" },
      }),
    ).toBe(false);
    expect(
      failsOnToolError(
        { failOnToolError: false },
        {
          goalCompletion: { role: "advisory" },
          toolExecution: { role: "required" },
        },
      ),
    ).toBe(true);
  });

  it("does not turn an inherited requirement into a case check on save", () => {
    const inherited = { mode: "inherit" as const, list: [] };
    expect(withToolCheck(inherited, false)).toBe(inherited);
    const explicit = withToolCheck(inherited, true);
    expect(withToolCheck(explicit, true)).toBe(explicit);
    expect(withToolCheck(explicit, false)).toEqual({
      mode: "extend",
      list: [],
    });
  });
  it("is on unless the case stores false", () => {
    expect(failsOnToolError(undefined)).toBe(true);
    expect(failsOnToolError({})).toBe(true);
    expect(failsOnToolError({ failOnToolError: true })).toBe(true);
    expect(failsOnToolError({ failOnToolError: "false" })).toBe(true);
    expect(failsOnToolError({ failOnToolError: false })).toBe(false);
  });
});

describe("withFailOnToolError", () => {
  it("stores false beside the case's other settings", () => {
    expect(withFailOnToolError(undefined, false)).toEqual({
      failOnToolError: false,
    });
    expect(withFailOnToolError({ temperature: 0.2 }, false)).toEqual({
      temperature: 0.2,
      failOnToolError: false,
    });
  });

  it("drops the key when turned back on", () => {
    expect(
      withFailOnToolError({ temperature: 0.2, failOnToolError: false }, true),
    ).toEqual({ temperature: 0.2 });
    expect(
      withFailOnToolError({ failOnToolError: false }, true),
    ).toBeUndefined();
    expect(withFailOnToolError(undefined, true)).toBeUndefined();
  });
});
