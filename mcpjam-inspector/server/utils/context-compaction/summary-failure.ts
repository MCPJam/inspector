import { isAbortError } from "@/shared/abort-errors";

export async function summarizeForCompaction<T>(
  summarize: () => Promise<T>,
  trigger: "refusal" | "usage",
  signal?: AbortSignal,
): Promise<{ summary: T; startedAt: number }> {
  const startedAt = Date.now();
  try {
    return { summary: await summarize(), startedAt };
  } catch (error) {
    if (trigger !== "usage" || signal?.aborted || isAbortError(error)) {
      throw error;
    }
    throw Object.assign(
      new Error("Context length exceeded", { cause: error }),
      { failureCode: "context_length_exceeded", status: 400 },
    );
  }
}
