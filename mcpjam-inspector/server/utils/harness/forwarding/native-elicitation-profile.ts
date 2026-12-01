import { z } from "zod/v4";

// Measured initialize from CLI 2.1.245. 2.1.290 is admitted on the same form
// until a live requalification records a different profile.
const NATIVE_ELICITATION_RUNTIME_VERSIONS = new Set(["2.1.245", "2.1.290"]);
const formProfile = z.strictObject({
  elicitation: z.strictObject({ form: z.strictObject({}) }),
  roots: z.strictObject({ listChanged: z.literal(true) }),
});
const formProfileWithoutHandler = formProfile.omit({ elicitation: true });

export function isNativeElicitationProfile(
  capabilities: unknown,
  runtimeVersion?: string,
): boolean {
  return (
    runtimeVersion !== undefined &&
    NATIVE_ELICITATION_RUNTIME_VERSIONS.has(runtimeVersion) &&
    formProfile.safeParse(capabilities).success
  );
}

/** A suite without saved replies probes without elicitation. Its native
 * handler owns the saved form declaration and refuses unexpected input. */
export function isNativeTurnFormProfile(
  observed: unknown,
  runtimeVersion?: string,
  boundedSuiteDeclaration?: unknown,
): boolean {
  return isNativeElicitationProfile(observed, runtimeVersion) || (
    isNativeElicitationProfile(boundedSuiteDeclaration, runtimeVersion) &&
    formProfileWithoutHandler.safeParse(observed).success
  );
}
