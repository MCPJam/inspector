import { isAbortError } from "@/shared/abort-errors";

export async function summarizeForCompaction<T>(
  summarize: () => Promise<T>,
  trigger: "refusal" | "usage",
): Promise<{ summary: T; startedAt: number }> {
  const startedAt = Date.now();
  try {
    return { summary: await summarize(), startedAt };
  } catch (error) {
    if (trigger !== "usage" || isAbortError(error)) throw error;
    throw Object.assign(new Error("Context length exceeded"), {
      failureCode: "context_length_exceeded",
      status: 400,
    });
  }
}
