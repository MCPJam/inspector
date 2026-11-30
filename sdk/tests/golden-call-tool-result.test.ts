import { describe, expect, it } from "vitest";
import { isCallToolResult } from "../src/mcp-client-manager/result-guards.js";
import { checkGolden } from "./golden/golden.js";

// python/src/mcpjam/results.py ports this guard; its test reads the same
// fixture.
describe("call-tool-result golden fixture", () => {
  it.each(checkGolden<unknown, boolean>("call-tool-result", isCallToolResult))(
    "$name",
    ({ expected, actual }) => {
      expect(actual).toBe(expected);
    }
  );
});
