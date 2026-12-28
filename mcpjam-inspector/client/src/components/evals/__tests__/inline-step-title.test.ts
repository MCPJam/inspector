import { describe, expect, it } from "vitest";
import type { AssertStep, TestStep } from "@/shared/steps";
import { inlineStepTitle } from "../inline-step-title";

const fallbackTitle = "Other step";

const assertStep = (assertion: AssertStep["assertion"]): AssertStep => ({
  id: "assert-1",
  kind: "assert",
  assertion,
});

describe("inlineStepTitle", () => {
  it.each([true, false])(
    "keeps widget assertions on the fallback when inlineInspector=%s",
    (inlineInspector) => {
      const step = assertStep({
        kind: "textVisible",
        toolName: "search",
        text: "Results",
      });

      expect(inlineStepTitle(step, inlineInspector, fallbackTitle)).toBe(
        fallbackTitle,
      );
    },
  );

  it.each([true, false])(
    "keeps ordinary assertions on the fallback when inlineInspector=%s",
    (inlineInspector) => {
      const step = assertStep({ type: "noToolErrors" });

      expect(inlineStepTitle(step, inlineInspector, fallbackTitle)).toBe(
        fallbackTitle,
      );
    },
  );

  it.each([true, false])(
    "labels toolCalledWith as an exact argument match when inlineInspector=%s",
    (inlineInspector) => {
      const step = assertStep({
        type: "toolCalledWith",
        toolName: "search",
        args: { args: {} },
      });

      expect(inlineStepTitle(step, inlineInspector, fallbackTitle)).toBe(
        "Exact argument match",
      );
    },
  );

  it.each([
    { inlineInspector: true, expected: "Response contains expected text" },
    { inlineInspector: false, expected: fallbackTitle },
  ])(
    "labels responseContains according to inlineInspector=%s",
    ({ inlineInspector, expected }) => {
      const step = assertStep({
        type: "responseContains",
        needle: "Results",
      });

      expect(inlineStepTitle(step, inlineInspector, fallbackTitle)).toBe(
        expected,
      );
    },
  );

  it.each([true, false])(
    "keeps non-assert steps on the fallback when inlineInspector=%s",
    (inlineInspector) => {
      const step: TestStep = {
        id: "interact-1",
        kind: "interact",
        toolName: "search",
        action: {
          kind: "click",
          target: { role: { role: "button", name: "Open" } },
        },
      };

      expect(inlineStepTitle(step, inlineInspector, fallbackTitle)).toBe(
        fallbackTitle,
      );
    },
  );
});
