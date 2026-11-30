import { isRecord } from "./metadata.js";
import { isRawTaskShaped } from "./evidence.js";

export const RELATED_TASK_META_KEY = "io.modelcontextprotocol/related-task";

/**
 * The raw answers to this run's `tasks/result` requests that carried a
 * result, in arrival order. Read raw because the decoded result can lose the
 * `_meta` key the related-task rule grades.
 */
export function findRawTaskResults(
  messages: unknown[],
  resultRequestIds: ReadonlySet<string>
): Array<Record<string, unknown>> {
  return messages.flatMap((message) => {
    if (!isRecord(message) || !isRecord(message.result)) return [];
    const id = message.id;
    return (typeof id === "string" || typeof id === "number") &&
      resultRequestIds.has(String(id))
      ? [message.result]
      : [];
  });
}

/**
 * What a 2025-11-25 `tasks/result` answer for a task made by `tools/call` gets
 * wrong. tasks.mdx:466: it MUST return "exactly what the underlying request
 * would have returned", here a `CallToolResult`, whose `content` is required
 * (the client SDK refuses one without it). tasks.mdx:755: it "MUST include"
 * the related-task key in `_meta`. `checkRelatedTask` is false when only the
 * decoded result was seen, which may have lost `_meta`.
 */
export function taskResultPayloadViolations(
  result: Record<string, unknown>,
  taskId: string,
  checkRelatedTask = true
): string[] {
  const violations: string[] = [];
  if (isRawTaskShaped(result)) {
    violations.push(
      `tasks/result returned a task object (status ${JSON.stringify(
        result.status
      )}) instead of the tools/call result`
    );
  } else if (!Array.isArray(result.content)) {
    violations.push(
      "tasks/result must return exactly what the tools/call would have returned, a CallToolResult, but the answer has no content array"
    );
  }
  const related = isRecord(result._meta)
    ? result._meta[RELATED_TASK_META_KEY]
    : undefined;
  const relatedTaskId = isRecord(related) ? related.taskId : undefined;
  if (checkRelatedTask && relatedTaskId !== taskId) {
    violations.push(
      `tasks/result must include _meta["${RELATED_TASK_META_KEY}"] with taskId ${JSON.stringify(
        taskId
      )}${
        relatedTaskId === undefined
          ? ", and it has none"
          : `; got ${JSON.stringify(relatedTaskId)}`
      }`
    );
  }
  return violations;
}
