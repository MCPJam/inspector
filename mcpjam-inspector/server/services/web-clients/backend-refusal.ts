/**
 * How the backend's web-client service says no: a `ConvexError` carrying a
 * code. Its own module, so any service client can read one without
 * importing the others.
 */
import { ConvexError } from "convex/values";

/** The `code` of a backend refusal, or undefined for any other failure. */
export function refusalCode(error: unknown): string | undefined {
  if (
    !(error instanceof ConvexError) &&
    (error as Error | undefined)?.name !== "ConvexError"
  )
    return undefined;
  const code = (error as { data?: { code?: unknown } }).data?.code;
  return typeof code === "string" ? code : undefined;
}
