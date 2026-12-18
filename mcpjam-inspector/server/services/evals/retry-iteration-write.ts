import { ConvexError } from "convex/values";

/** Only for writes fenced by attempt or terminal state in the mutation. */
export async function retryIterationWrite<T>(
  write: () => Promise<T>,
): Promise<T> {
  for (let retry = 0; ; retry++) {
    try {
      return await write();
    } catch (error) {
      if (
        retry >= 3 ||
        !(error instanceof Error) ||
        error instanceof ConvexError ||
        /ArgumentValidationError|unauthorized|cancelled|not found/i.test(
          error.message,
        ) ||
        !/timed out|timeout|execution time limit|changed while this mutation was being run|OptimisticConcurrencyControlFailure|connection reset|ECONNRESET|fetch failed/i.test(
          error.message,
        )
      ) {
        throw error;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, (100 + Math.random() * 100) * 2 ** retry),
      );
    }
  }
}
