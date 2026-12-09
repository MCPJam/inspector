import { describe, expect, it } from "vitest";
import { redactTelemetryString } from "../src/telemetry-redaction.js";
import { checkGolden } from "./golden/golden.js";

// python/src/mcpjam/_runtime/redaction.py ports these string rules; its test
// reads the same fixture.
describe("redaction golden fixture", () => {
  it.each(checkGolden<string, string>("redaction", redactTelemetryString))(
    "$name",
    ({ expected, actual }) => {
      expect(actual).toBe(expected);
    }
  );
});
