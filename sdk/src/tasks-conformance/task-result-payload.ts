import { isRecord } from "./metadata.js";
import { TASK_STATUSES } from "./shapes.js";
import { WireSchemaValidator } from "../mcp-conformance/wire-schema.js";
import type { McpProtocolVersion } from "../mcp-client-manager/mcp-protocol-version.js";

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

const validators = new Map<McpProtocolVersion, WireSchemaValidator>();

function schemaFor(protocolVersion: McpProtocolVersion): WireSchemaValidator {
  let validator = validators.get(protocolVersion);
  if (!validator) {
    validator = new WireSchemaValidator({ protocolVersion });
    validators.set(protocolVersion, validator);
  }
  return validator;
}

const NO_CONTENT = "no content array";

/**
 * What a tool result gets wrong against the revision's `CallToolResult`:
 * `content` is required and each entry is a `ContentBlock`; `isError` and
 * `structuredContent` are optional. `resultType` is left out on purpose: the
 * 2026-07-28 core requires it on a response, but a task's inline `result` is
 * the tool result without it (the extension's examples carry none).
 */
function callToolResultIssues(
  result: Record<string, unknown>,
  protocolVersion: McpProtocolVersion
): string[] {
  if (!Array.isArray(result.content)) return [NO_CONTENT];
  const schema = schemaFor(protocolVersion);
  const issues = result.content.flatMap((entry, index) =>
    schema.conformsTo("ContentBlock", entry)
      ? []
      : [
          `content[${index}] is not a valid content block (text, image, audio, resource_link or resource)`,
        ]
  );
  if (result._meta !== undefined && !isRecord(result._meta)) {
    issues.push("_meta must be an object");
  }
  if (result.isError !== undefined && typeof result.isError !== "boolean") {
    issues.push("isError must be a boolean");
  }
  if (
    result.structuredContent !== undefined &&
    !isRecord(result.structuredContent)
  ) {
    issues.push("structuredContent must be an object");
  }
  return issues;
}

const describeType = (value: unknown) =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? "an array"
      : `a ${typeof value}`;

/**
 * What a 2026-07-28 completed task's inline `result` gets wrong. It is the
 * tools/call result, so it is graded as a `CallToolResult`.
 */
export function completedTaskResultProblem(
  result: unknown
): string | undefined {
  if (result === undefined) {
    return "a completed task must carry its result INLINE on tasks/get (the extension has no tasks/result)";
  }
  if (!isRecord(result)) {
    return `a completed task's result must be the tools/call result, a CallToolResult object; got ${describeType(result)}`;
  }
  const issues = callToolResultIssues(result, "2026-07-28").map((issue) =>
    issue === NO_CONTENT
      ? "a completed task's result must be the tools/call result, a CallToolResult, but it has no content array"
      : `a completed task's result ${issue}`
  );
  return issues.length > 0 ? issues.join("; ") : undefined;
}

/** What a 2026-07-28 failed task's `error` gets wrong, against the core `Error`. */
export function failedTaskErrorProblem(error: unknown): string | undefined {
  return schemaFor("2026-07-28").conformsTo("Error", error)
    ? undefined
    : "a failed task's error must be a JSON-RPC error object with a numeric code and a string message";
}

/**
 * What a 2025-11-25 `tasks/result` answer for a task made by `tools/call` gets
 * wrong. tasks.mdx:466: it MUST return "exactly what the underlying request
 * would have returned", here a `CallToolResult` (the client SDK refuses one
 * without `content`). tasks.mdx:755: it "MUST include" the related-task key in
 * `_meta`. `checkRelatedTask` is false when only the decoded result was seen,
 * which may have lost `_meta`.
 */
export function taskResultPayloadViolations(
  result: Record<string, unknown>,
  taskId: string,
  checkRelatedTask = true
): string[] {
  const violations: string[] = [];
  // A task object where the result belongs. `resultType: "task"` is the
  // extension's discriminator, not this wire's: the 2025-11-25 result allows
  // extra members, so it is not read here.
  if (
    typeof result.status === "string" &&
    TASK_STATUSES.has(result.status) &&
    !Array.isArray(result.content)
  ) {
    violations.push(
      `tasks/result returned a task object (status ${JSON.stringify(
        result.status
      )}) instead of the tools/call result`
    );
  } else {
    for (const issue of callToolResultIssues(result, "2025-11-25")) {
      violations.push(
        issue === NO_CONTENT
          ? "tasks/result must return exactly what the tools/call would have returned, a CallToolResult, but the answer has no content array"
          : `tasks/result ${issue}`
      );
    }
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
