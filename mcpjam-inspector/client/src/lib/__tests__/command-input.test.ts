import { describe, expect, it } from "vitest";
import { parseCommandInput } from "../command-input";

describe("parseCommandInput", () => {
  it("preserves quoted arguments and empty quoted arguments", () => {
    expect(
      parseCommandInput('node server.js --config "My Files/config.json" ""'),
    ).toEqual({
      command: "node",
      args: ["server.js", "--config", "My Files/config.json", ""],
    });
  });
});
