export const MAX_WIDGET_FOLLOWUP_TURNS = 3;

export type WidgetFollowUpConsumption<T> =
  | { status: "complete"; delivered: number }
  | { status: "cancelled"; delivered: number }
  | { status: "terminal"; delivered: number; outcome: T };

export async function consumeWidgetFollowUps<T>(options: {
  drainFollowUps: (signal?: AbortSignal) => Promise<string[]>;
  maxTurns?: number;
  signal?: AbortSignal;
  getSignal?: () => AbortSignal | undefined;
  isAborted?: () => boolean;
  onFollowUp: (text: string) => Promise<T>;
  shouldStop: (outcome: T) => boolean;
  onDrained?: (count: number) => void;
  onBudgetExhausted?: () => void;
}): Promise<WidgetFollowUpConsumption<T>> {
  let remaining = Math.min(options.maxTurns ?? MAX_WIDGET_FOLLOWUP_TURNS, MAX_WIDGET_FOLLOWUP_TURNS);
  let delivered = 0;
  const activeSignal = () => options.getSignal?.() ?? options.signal;

  while (remaining > 0) {
    const signal = activeSignal();
    if (options.isAborted?.() || signal?.aborted) {
      return { status: "cancelled", delivered };
    }
    const followUps = await options.drainFollowUps(signal);
    if (options.isAborted?.() || activeSignal()?.aborted) {
      return { status: "cancelled", delivered };
    }
    options.onDrained?.(followUps.length);
    if (followUps.length === 0) return { status: "complete", delivered };

    for (const text of followUps) {
      if (options.isAborted?.() || activeSignal()?.aborted) {
        return { status: "cancelled", delivered };
      }
      if (remaining === 0) {
        options.onBudgetExhausted?.();
        return { status: "complete", delivered };
      }

      remaining -= 1;
      const outcome = await options.onFollowUp(text);
      delivered += 1;
      if (options.shouldStop(outcome)) {
        return { status: "terminal", delivered, outcome };
      }
    }
  }

  return { status: "complete", delivered };
}
