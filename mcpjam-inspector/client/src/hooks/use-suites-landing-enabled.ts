import { useFeatureFlagEnabled } from "@/lib/feature-flags";

/** The Evaluate landing with Suites | Runs tabs and suite rows (EFTW-15). */
export const SUITES_LANDING_FEATURE_FLAG = "eval-suites-landing";

/** `undefined` while flags load; Evaluate shows today's landing until `true`. */
export function useSuitesLandingEnabled(): boolean | undefined {
  return useFeatureFlagEnabled(SUITES_LANDING_FEATURE_FLAG);
}
