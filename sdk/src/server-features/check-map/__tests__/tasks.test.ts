import { describe, expect, it } from "vitest";
import { checksForFeature, featuresForCheck } from "../index.js";

describe("tasks check map", () => {
  // T13 grades the 2025-11-25 `Task` from `tasks/get` as well as the
  // extension's, so its verdict is evidence for both forms, like T6's.
  it("maps TTL And Poll Interval Are Integers to the core and the extension feature", () => {
    expect(featuresForCheck("tasks:tasks-ttl-integer-shape")).toEqual([
      "tasks.core.get",
      "tasks.ext.polling",
    ]);
    expect(checksForFeature("tasks.core.get")).toContain(
      "tasks:tasks-ttl-integer-shape"
    );
  });
});
