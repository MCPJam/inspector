import type { MCPTasksCheckId, MCPTasksCheckResult } from "./types.js";
export const CHECK_METADATA: Record<
  MCPTasksCheckId,
  Pick<MCPTasksCheckResult, "id" | "category" | "title" | "description">
> = {
  "tasks-result-type-discipline": {
    id: "tasks-result-type-discipline",
    category: "creation",
    title: "Result Type Discipline",
    description:
      'A task-eligible tools/call returns either a normal tool result or a flat CreateTaskResult with resultType "task" and a server-generated taskId.',
  },
  "tasks-created-task-readable": {
    id: "tasks-created-task-readable",
    category: "creation",
    title: "Created Task Is Readable Right Away",
    description:
      "The server returns a new task only once tasks/get can read it. A tasks/get sent right after the task is created gets the task.",
  },
  "tasks-undeclared-creation-refused": {
    id: "tasks-undeclared-creation-refused",
    category: "creation",
    title: "Undeclared Task Creation Refused",
    description:
      "On the extension wire, a tools/call that did not carry the extension declaration must not come back as a CreateTaskResult: the server either answers normally or rejects with -32021.",
  },
  "tasks-undeclared-capability-rejected": {
    id: "tasks-undeclared-capability-rejected",
    category: "lifecycle",
    title: "Undeclared Capability Rejected",
    description:
      "tasks/get, tasks/update, tasks/cancel and a task-filtered subscriptions/listen sent WITHOUT the extension declaration must each be rejected with -32021 (Missing Required Client Capability).",
  },
  "tasks-ttl-shape": {
    id: "tasks-ttl-shape",
    category: "lifecycle",
    title: "TTL And Poll Interval Shapes",
    description:
      "Task TTL and poll interval use the era-native shapes: `ttlMs: number|null` / `pollIntervalMs` on the extension, `ttl: number|null` / `pollInterval` on the legacy wire.",
  },
  "tasks-inline-result": {
    id: "tasks-inline-result",
    category: "lifecycle",
    title: "Completed Task Carries Its Result",
    description:
      "A completed task exposes its result the era-native way: inline on the extension's tasks/get, via tasks/result on the legacy wire.",
  },
  "tasks-mcp-name-routing": {
    id: "tasks-mcp-name-routing",
    category: "lifecycle",
    title: "Mcp-Name Task Routing",
    description:
      "Over HTTP, tasks/get is sent with Mcp-Name set to the task id (captured off the fetch seam) and accepted by the server.",
  },
  "tasks-invalid-task-id-rejected": {
    id: "tasks-invalid-task-id-rejected",
    category: "lifecycle",
    title: "Invalid Task Id Rejected",
    description:
      "A task id the server never issued is rejected with -32602 (Invalid params). On 2025-11-25 that is required on tasks/get, tasks/result and tasks/cancel. On the extension it is required on tasks/get, and on tasks/update and tasks/cancel it is a SHOULD, reported as advice.",
  },
  "tasks-status-payload-shape": {
    id: "tasks-status-payload-shape",
    category: "lifecycle",
    title: "Status Payload Shape",
    description:
      "Each observed task status carries the payload its status requires: `result` on completed, `error` on failed, `inputRequests` on input_required.",
  },
  "tasks-get-status-valid": {
    id: "tasks-get-status-valid",
    category: "lifecycle",
    title: "Task Read Includes A Valid Status",
    description:
      "Every tasks/get answer includes the task's status, and it is one of working, input_required, completed, failed or cancelled.",
  },
  "tasks-cancel-ack-shape": {
    id: "tasks-cancel-ack-shape",
    category: "lifecycle",
    title: "Cancel Acknowledged With An Empty Result",
    description:
      "tasks/cancel is acknowledged with an empty result rather than a task state, and the task's observable status is allowed to remain non-terminal afterwards.",
  },
  "tasks-update-ack-shape": {
    id: "tasks-update-ack-shape",
    category: "lifecycle",
    title: "Update Acknowledged With An Empty Result",
    description:
      'tasks/update answering a task\'s input_required is acknowledged with an empty result carrying resultType "complete"; the task is not required to reach a terminal status afterwards.',
  },
  "tasks-input-requests-complete": {
    id: "tasks-input-requests-complete",
    category: "lifecycle",
    title: "Input Requests Listed While Waiting For Input",
    description:
      "A task that is waiting for input lists the requests it is waiting on. An input_required task with no inputRequests, or an empty one, fails.",
  },
  "tasks-input-request-key-not-reused": {
    id: "tasks-input-request-key-not-reused",
    category: "lifecycle",
    title: "Answered Input Request Key Not Reused",
    description:
      "After the answer to an input request is delivered, the server does not ask a new question under the same key.",
  },
  "tasks-input-request-key-one-request": {
    id: "tasks-input-request-key-one-request",
    category: "lifecycle",
    title: "Input Request Key Keeps One Request",
    description:
      "While a task waits for input, each key in inputRequests holds the same request on every tasks/get. The server does not use one key for two different requests.",
  },
  "tasks-input-request-keys-unique": {
    id: "tasks-input-request-keys-unique",
    category: "lifecycle",
    title: "Input Request Keys Stay Unique For The Whole Task",
    description:
      "Each key in a task's inputRequests is used for one request over the task's lifetime. It never holds a different request, and it never comes back after its answer is delivered.",
  },
  "tasks-ttl-integer-shape": {
    id: "tasks-ttl-integer-shape",
    category: "lifecycle",
    title: "TTL And Poll Interval Are Integers",
    description:
      "The task's TTL and poll interval are integer milliseconds, as each wire's schema types them: ttl and pollInterval on 2025-11-25, ttlMs and pollIntervalMs on the extension.",
  },
  "tasks-undeclared-capability-names-requirements": {
    id: "tasks-undeclared-capability-names-requirements",
    category: "lifecycle",
    title: "Undeclared Capability Error Names What Is Missing",
    description:
      "A -32021 rejection carries error.data.requiredCapabilities naming the capability the client failed to declare.",
  },
  "tasks-partial-update-keeps-unanswered": {
    id: "tasks-partial-update-keeps-unanswered",
    category: "lifecycle",
    title: "Partial Answer Keeps Unanswered Requests",
    description:
      "After a client answers only some of a task's input requests, the task still lists the unanswered ones in inputRequests while it waits for them.",
  },
  "tasks-listen-no-progress-or-log": {
    id: "tasks-listen-no-progress-or-log",
    category: "lifecycle",
    title: "No Progress Or Logs On A Task's Listen Stream",
    description:
      "The server sends no progress or log notifications on a subscriptions/listen stream opened for a task.",
  },
  "tasks-undeclared-unknown-task-rejected": {
    id: "tasks-undeclared-unknown-task-rejected",
    category: "lifecycle",
    title: "Undeclared Request For An Unknown Task Rejected",
    description:
      "tasks/get, tasks/update and tasks/cancel sent WITHOUT the extension declaration for a task id the server never issued must be rejected with -32021 (Missing Required Client Capability) on HTTP 400. tasks/get may answer -32602 instead: the extension makes both errors a MUST there and does not order them. On tasks/update and tasks/cancel -32602 is only a SHOULD, so -32021 is required.",
  },
};
