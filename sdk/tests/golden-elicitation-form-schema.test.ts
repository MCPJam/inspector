import { describe, expect, it } from "vitest";
import { selectElicitationFormSchema } from "../src/mcp-client-manager/elicitation-form-schema.js";
import { checkGolden } from "./golden/golden.js";

type Input = {
  params: Record<string, unknown> | null;
  options: { extensionForms: boolean };
};

// python/src/mcpjam/elicitation.py ports this selector; its test reads the
// same fixture.
describe("elicitation-form-schema golden fixture", () => {
  it.each(
    checkGolden<Input, unknown>(
      "elicitation-form-schema",
      ({ params, options }) =>
        selectElicitationFormSchema(params ?? undefined, options)
    )
  )("$name", ({ expected, actual }) => {
    expect(actual).toEqual(expected);
  });
});
