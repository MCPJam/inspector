import { expect, it } from "vitest";
import {
  claudeInventorySchema,
  compactInventory,
} from "@/shared/claude-inventory";
import { limitInventory, projectDispatch } from "../claude-dispatch.js";

it("keeps 32 ordered retries under 4 KiB without aliasing different metadata", () => {
  const entries = Array.from({ length: 27 }, (_, i) => ({ name: "tool" + i }));
  const attempts = Array.from(
    { length: 32 },
    (_, i) =>
      projectDispatch(
        JSON.stringify({
          tools:
            i === 1
              ? [{ ...entries[0], defer_loading: true }, ...entries.slice(1)]
              : entries,
        }),
        crypto.randomUUID(),
      )!,
  );
  const compact = compactInventory(
    limitInventory({ source: "local", attempts }),
  );
  expect(JSON.stringify(compact).length).toBeLessThanOrEqual(4096);
  expect(compact.attempts[2].entries).toBe(0);
  expect(claudeInventorySchema.parse(compact).attempts).toEqual(attempts);
  compact.attempts[3].entries = 2;
  expect(claudeInventorySchema.safeParse(compact).success).toBe(false);
});

it("keeps protocol references without claiming empty definitions", () => {
  const block = { type: "tool_reference", tool_name: "Read" };
  const request = { messages: [{ content: [block] }] };
  expect(projectDispatch(JSON.stringify(request), "a")).toEqual({
    id: "a",
    entries: [["reference", "Read"]],
  });
  expect(projectDispatch(JSON.stringify({ tools: [] }), "b")?.empty).toBe(true);
  expect(projectDispatch(JSON.stringify({ tools: {} }), "c")).toBeUndefined();
});
