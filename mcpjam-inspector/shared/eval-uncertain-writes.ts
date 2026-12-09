/**
 * Write calls a cancelled Eval iteration dispatched whose result never came
 * back. The server may still have committed them, so running the case again
 * can repeat the write.
 *
 * Stored at `metadata.uncertainWrites`; the backend's
 * `convex/lib/stoppedIterationToolCalls.ts` writes the same key.
 */
export const UNCERTAIN_WRITES_KEY = "uncertainWrites";

export type UncertainWrite = {
  toolName: string;
  serverId?: string;
  toolCallId?: string;
};

/** The uncertain writes one iteration recorded. */
export function uncertainWritesOf(
  metadata: Record<string, unknown> | undefined,
): UncertainWrite[] {
  const value = metadata?.[UNCERTAIN_WRITES_KEY];
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is UncertainWrite =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as { toolName?: unknown }).toolName === "string",
  );
}

/** Each tool with an uncertain write across these iterations, once, in order. */
export function uncertainWriteToolNames(
  iterations: readonly { metadata?: Record<string, unknown> }[] | undefined,
): string[] {
  const names = new Set<string>();
  for (const iteration of iterations ?? []) {
    for (const write of uncertainWritesOf(iteration.metadata)) {
      names.add(write.toolName);
    }
  }
  return [...names];
}
