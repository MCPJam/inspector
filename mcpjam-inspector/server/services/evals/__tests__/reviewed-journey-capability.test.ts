import { expect, it } from "vitest";
import {
  requireReviewedJourneyCapability,
  reviewedJourneyCapabilitySchema,
} from "../reviewed-journey-capability.js";

it.each([
  { mockId: "mock-1", mockVersion: 2 },
  { reference: { serverId: "reference-1", version: "echo-add-v1" } },
])("accepts a matching authorized target: %o", (target) => {
  const fresh = {
    ...target,
    available: true,
    goalCompletion: { role: "required", threshold: 0.8 },
  };
  const reviewed = reviewedJourneyCapabilitySchema.parse({
    goalCompletion: { threshold: 0.8, role: "required" },
    available: true,
    ...target,
  });

  expect(() => requireReviewedJourneyCapability(reviewed, fresh)).not.toThrow();
});
