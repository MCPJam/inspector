import { isDeepStrictEqual } from "node:util";
import type { z } from "zod";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";

import { reviewedJourneyCapabilitySchema } from "@mcpjam/sdk/platform";
export { reviewedJourneyCapabilitySchema };

export function requireReviewedJourneyCapability(
  reviewed: z.infer<typeof reviewedJourneyCapabilitySchema> | undefined,
  freshCapability: unknown,
) {
  if (!reviewed) return;
  const fresh = reviewedJourneyCapabilitySchema.safeParse(freshCapability);
  if (!fresh.success || !isDeepStrictEqual(reviewed, fresh.data)) {
    throw new WebRouteError(
      409,
      ErrorCode.JOURNEY_STALE_PIN,
      "Refresh the estimate and review the Journey before starting it.",
      { reason: "JOURNEY_CAPABILITY_CHANGED" },
    );
  }
}
