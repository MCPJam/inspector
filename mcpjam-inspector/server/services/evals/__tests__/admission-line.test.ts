import { expect, it } from "vitest";
import { createAdmissionLine } from "../admission-line";

it("starts work inside the call when a slot is free", () => {
  const lane = createAdmissionLine(1).join();
  let started = false;
  void lane.admit(async () => {
    started = true;
  });
  expect(started).toBe(true);
});
