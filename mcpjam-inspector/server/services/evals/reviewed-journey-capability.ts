import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";

const reviewedGrading = {
  available: z.literal(true),
  goalCompletion: z.strictObject({
    role: z.enum(["required", "advisory"]),
    threshold: z.number().min(0).max(1),
  }),
};

export const reviewedJourneyCapabilitySchema = z.union([
  z.strictObject({
    ...reviewedGrading,
    mockId: z.string().min(1),
    mockVersion: z.number().int().positive(),
  }),
  z.strictObject({
    ...reviewedGrading,
    reference: z.strictObject({
      serverId: z.string().min(1),
      version: z.string().min(1),
    }),
  }),
]);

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
