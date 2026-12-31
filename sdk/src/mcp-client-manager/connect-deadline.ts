import { SdkError, SdkErrorCode } from "@modelcontextprotocol/client";

/**
 * Bound a whole `connect`. The request timeout starts at `initialize`, after
 * the transport has started, so a server that never answers the SSE event
 * stream would otherwise be waited on forever.
 */
export async function withConnectDeadline<T>(
  connect: Promise<T>,
  timeout: number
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
    return await Promise.race([connect, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
