import { SdkError, SdkErrorCode } from "@modelcontextprotocol/client";

/**
 * Bound a whole `connect`. The request timeout starts at `initialize`, after
 * the transport has started, so a server that never answers the SSE event
 * stream would otherwise be waited on forever.
 */
export async function withConnectDeadline<T>(
  connect: Promise<T>,
  timeout: number,
  wait: (pending: Promise<T>) => Promise<T>
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new SdkError(
          SdkErrorCode.RequestTimeout,
          `Connection timed out after ${timeout}ms`,
          { timeout }
        )
      );
    }, timeout);
  });
  try {
    // Keep cancellation inside the timer's lifetime. The transport can
    // stay pending after abort. A timeout must also release the abort listener.
    return await wait(Promise.race([connect, deadline]));
  } finally {
    clearTimeout(timer);
  }
}
