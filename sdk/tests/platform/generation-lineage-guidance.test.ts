import { describe, expect, it } from "vitest";
import { ALL_OPERATIONS } from "../../src/platform/operations";

/**
 * The generation tools say what a draft's lineage is and that create_goal
 * keeps it (KES-1221 I2). It is worded as a statement, not a direction to
 * call create_goal, as MCPJam's hosted descriptions are since #6951.
 */

const catalog = ALL_OPERATIONS.map((operation) => ({
  name: operation.name,
  description: operation.description,
}));
const describedAs = (name: string) =>
  catalog.find((tool) => tool.name === name)!.description;

describe("generation tools describe a draft's lineage", () => {
  it.each(["generate_goals", "generate_personas"])(
    "%s names sources, possibleGap and create_goal",
    (name) => {
      const description = describedAs(name);
      expect(description).toContain("sources");
      expect(description).toContain("possibleGap");
      expect(description).toContain("create_goal accepts");
    }
  );
});
