import { z } from "zod";
import { PluginInvocationError } from "./invocation.js";

const conflictSchema = z.object({
  controlHash: z.string().regex(/^[a-f0-9]{64}$/),
  instanceId: z.string().uuid(),
});
type Observed = z.infer<typeof conflictSchema>;

export class ActivationConflict extends Error {
  readonly observed: Observed;
  constructor(value: unknown) {
    super("ACTIVATION_BINDING_CHANGED");
    const result = conflictSchema.safeParse(value);
    if (!result.success) throw new PluginInvocationError("INSTANCE_CONTROL_INVALID");
    this.observed = result.data;
  }
}

export type ActivationAttempt =
  | { mode: "open" }
  | { mode: "replace" | "read"; previous: Observed };

/** Each attempt admits the request again and rebuilds the catalog and UI.
 * Only a confirmed conflict permits a replacement. An uncertain write must
 * never be undone: another opener may already be using its operation. */
export function activationOpen<T>(open: (attempt: ActivationAttempt) => Promise<T>) {
  return async () => {
    try {
      return await open({ mode: "open" });
    } catch (error) {
      if (!(error instanceof ActivationConflict)) throw error;
      const previous = error.observed;
      try {
        return await open({ mode: "replace", previous });
      } catch (race) {
        // The original may expire between observing it and replacing it.
        // Try once without permission to replace a newer winner.
        if (
          race instanceof PluginInvocationError &&
          race.code === "INSTANCE_UNAVAILABLE" &&
          !race.outcomeUnknown
        )
          return open({ mode: "open" });
        if (!(race instanceof ActivationConflict)) throw race;
        // A different binding won. Only resume it if fresh admission agrees.
        return open({ mode: "read", previous });
      }
    }
  };
}
