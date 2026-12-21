/**
 * Static, browser-safe catalog of every conformance check's title and
 * one-line description.
 *
 * WHY THIS EXISTS SEPARATELY: the canonical title/description strings live
 * next to the check implementations (`CORE_CHECKS`, `MODERN_CHECK_METADATA`,
 * the apps/tasks runner metadata, …), and those modules pull the whole
 * runner graph — raw HTTP probes, the MCP client, Node-only transitive deps.
 * A UI that wants to show what a suite WILL run, before it has run, cannot
 * import them. This module carries the same strings with no runtime
 * dependencies at all, so it is safe from the browser entry.
 *
 * DRIFT IS NOT ALLOWED TO PASS SILENTLY: every entry here is asserted equal
 * to its canonical source in `__tests__/conformance-catalog.test.ts`. Editing
 * a check's title or description without updating this file fails that test,
 * and vice versa. Adding a check fails typecheck here, because each record is
 * exhaustive over its suite's id union.
 */

import type { MCPCheckId, MCPReadinessId } from "./mcp-conformance/types.js";
import type {
  MCPAppsCheckId,
  MCPAppsReadinessId,
} from "./apps-conformance/types.js";
import type { MCPOAuthReadinessId } from "./oauth-conformance/types.js";
import type {
  MCPTasksCheckId,
  MCPTasksReadinessId,
} from "./tasks-conformance/types.js";

export interface ConformanceCheckInfo {
  title: string;
  description: string;
}

/** Protocol suite. Keys follow `MCP_CHECK_IDS` order. */
export const PROTOCOL_CHECK_CATALOG = {
  "server-initialize": {
    title: "Server Initialize",
    description: "Server responds to initialize and reports capabilities.",
  },
  ping: {
    title: "Ping",
    description: "Server responds to ping requests.",
  },
  "meta-key-prefix-format": {
    title: "Metadata Key Prefix Format",
    description:
      "The server uses dot-separated labels followed by a slash for each _meta key prefix.",
  },
  "meta-key-prefix-label-edges": {
    title: "Metadata Prefix Labels",
    description:
      "In each _meta key, every part of the prefix separated by dots starts with a letter and ends with a letter or digit.",
  },
  "meta-key-prefix-label-chars": {
    title: "Metadata Prefix Label Characters",
    description:
      "Between the first and last characters of each label in a _meta key prefix, the server uses only letters, digits and hyphens.",
  },
  "logging-set-level": {
    title: "Logging Set Level",
    description: "Server accepts logging/setLevel requests.",
  },
  "logging-capability-declared": {
    title: "Logging capability declared",
    description:
      "Servers that send log messages must declare the logging capability.",
  },
  "completion-complete": {
    title: "Completion Complete",
    description: "Server responds to completion/complete requests.",
  },
  "completions-capability-declared": {
    title: "Completions Capability Declared",
    description:
      "Servers that support completions must declare the completions capability.",
  },
  "capabilities-consistent": {
    title: "Capabilities Consistent",
    description:
      "Advertised server capabilities match the features actually exposed: a tools, prompts or resources listing the server did not declare is asked for and returns nothing.",
  },
  "messages-utf8-encoded": {
    title: "UTF-8 Message Encoding",
    description: "The server sends every JSON-RPC message in UTF-8.",
  },
  "meta-key-name-edges": {
    title: "Metadata Key Names",
    description:
      "The server starts and ends each nonempty name in a _meta key with a letter (A–Z or a–z) or a digit (0–9).",
  },
  "tools-list": {
    title: "Tools List",
    description: "Server lists tools with name, description, and input schema.",
  },
  "tools-input-schemas-valid": {
    title: "Tool Input Schemas Valid",
    description:
      "Checks tool input schema shape and, from MCP 2025-11-25, validity in its JSON Schema dialect.",
  },
  "tools-x-mcp-header-declarations-valid": {
    title: "x-mcp-header Declarations Valid",
    description:
      "Every published tool's SEP-2243 x-mcp-header declarations satisfy the spec's constraints: statically reachable through a chain of `properties`, an RFC 9110 token name, a primitive type, and case-insensitively unique.",
  },
  "prompts-list": {
    title: "Prompts List",
    description: "Server lists prompts with name and description.",
  },
  "prompt-embedded-resource-uri-valid": {
    title: "Prompt Embedded Resource URI Valid",
    description: "Embedded prompt resources include a valid URI.",
  },
  "prompt-embedded-resource-mime-type": {
    title: "Prompt Embedded Resource MIME Type Present",
    description: "Each embedded resource has a nonblank MIME type.",
  },
  "prompt-embedded-resource-text-or-blob": {
    title: "Prompt Embedded Resource Text Or Blob",
    description: "Embedded prompt resources include text or Base64 blob data.",
  },
  "prompt-image-data-base64": {
    title: "Prompt Image Data Base64",
    description: "Prompt image data uses standard Base64 encoding.",
  },
  "prompt-audio-data-base64": {
    title: "Prompt Audio Data Base64",
    description: "Prompt audio data uses standard Base64 encoding.",
  },
  "prompt-image-mime-type-valid": {
    title: "Prompt Image MIME Type Valid",
    description: "Each prompt image has a valid MIME type.",
  },
  "prompt-audio-mime-type-valid": {
    title: "Prompt Audio MIME Type Valid",
    description: "Each prompt audio block has a valid MIME type.",
  },
  "resources-list": {
    title: "Resources List",
    description: "Server lists resources with uri and name.",
  },
  "resource-uri-valid": {
    title: "Resource URI Valid",
    description: "Listed resources include a valid URI.",
  },
  "resource-custom-uri-scheme-rfc3986": {
    title: "Resource URI Scheme",
    description:
      "Resource URI schemes and literal resource-template scheme prefixes conform to RFC 3986.",
  },
  "protocol-invalid-method-error": {
    title: "Invalid Method Error",
    description:
      "Server answers an unrecognized method name with the JSON-RPC Method not found error (-32601), and with HTTP 404 on 2026-07-28.",
  },
  "error-response-echoes-request-id": {
    title: "Error Response Echoes Request ID",
    description:
      "Server's error response to a readable request carries that request's id, not null or another value.",
  },
  "late-cancellation-tolerated": {
    title: "Late Cancellation Tolerated",
    description:
      "Checks whether the server still answers requests after receiving a cancellation for a request it already answered.",
  },
  "protocol-version-header-invalid-rejected": {
    title: "Invalid Protocol Version Header Rejected",
    description:
      "A request with an invalid or unsupported MCP-Protocol-Version header is refused with HTTP 400 Bad Request.",
  },
  "localhost-host-rebinding-rejected": {
    title: "Reject Invalid Origin",
    description:
      "Checks whether the server rejects an untrusted Origin.",
  },
  "server-sse-polling-session": {
    title: "SSE Polling Session",
    description: "Server provides a streamable HTTP session id.",
  },
  "server-sse-streams-functional": {
    title: "Functional SSE Streams",
    description: "Concurrent SSE streams remain readable.",
  },
  "notification-post-accepted": {
    title: "Notification POST Accepted",
    description:
      "An accepted notification-only POST returns HTTP 202 Accepted with no body. An HTTP error leaves acceptance unverified.",
  },
  "notification-refusal-http-error": {
    title: "Notification Refusal Uses HTTP Error",
    description:
      "A server that cannot accept a notification answers with an HTTP error status like 400, not with HTTP 200 and a JSON-RPC error.",
  },
  "get-stream-or-405": {
    title: "GET Opens SSE Or Returns 405",
    description:
      "A GET to the MCP endpoint either opens a text/event-stream response or returns HTTP 405 Method Not Allowed.",
  },
  "session-id-visible-ascii": {
    title: "Session Id Visible ASCII",
    description:
      "A minted session id contains only visible ASCII characters (0x21 to 0x7E).",
  },
  "post-response-content-type": {
    title: "POST Response Content-Type",
    description:
      "The response to a JSON-RPC request carries Content-Type application/json or text/event-stream.",
  },
  "modern-client-handshake": {
    title: "Modern Client Handshake",
    description:
      "The official client negotiates the modern revision and receives the server's capabilities.",
  },
  "modern-server-discover": {
    title: "Modern Server Discovery",
    description:
      "server/discover returns the supported protocol versions, capabilities, and server identity.",
  },
  "modern-declared-list-answered": {
    title: "Declared Lists Answered",
    description:
      "A server that declares tools, prompts or resources answers that list call with the list.",
  },
  "modern-result-type-present": {
    title: "Modern Result Type",
    description:
      "Every modern result carries the wire member resultType. Tool results the run already got are read too.",
  },
  "modern-result-type-known": {
    title: "Known Result Types",
    description:
      "Every modern resultType is a value the server supports: complete or input_required, plus task when it advertises the tasks extension. Tool results the run already got are read too.",
  },
  "modern-input-required-only-on-mrtr-methods": {
    title: "Input Required Only On Supported Requests",
    description:
      "Only prompts/get, resources/read and tools/call are answered with input_required. Results the run already got are read too.",
  },
  "modern-no-server-requests-on-stream": {
    title: "No Server Requests On Answer Streams",
    description:
      "An SSE stream answering a request carries only notifications and the final response, never a request from the server. SSE answers the run already got are read too.",
  },
  "modern-cacheable-result-hints": {
    title: "Cacheable Result Hints",
    description: "Cacheable modern results carry ttlMs and cacheScope.",
  },
  "modern-cache-hint-coverage": {
    title: "Cache Hints On Every Cacheable Operation",
    description:
      "All six operations the caching utility names — server/discover, tools/list, prompts/list, resources/list, resources/templates/list, resources/read — carry ttlMs and cacheScope on a complete result.",
  },
  "modern-cache-hint-values-valid": {
    title: "Cache Hint Values Valid",
    description:
      'ttlMs is an integer >= 0 and cacheScope is exactly "public" or "private".',
  },
  "modern-cache-scope-stable-across-pages": {
    title: "Cache Scope Stable Across Pages",
    description:
      "Every page of a paginated list response carries the same cacheScope as the first.",
  },
  "modern-protocol-version-header-mismatch": {
    title: "Protocol Version Header Mismatch",
    description:
      "A MCP-Protocol-Version header disagreeing with the request envelope is rejected with HTTP 400 and JSON-RPC -32020, or -32022 from a server that doesn't support the header's revision.",
  },
  "modern-method-header-mismatch": {
    title: "Mcp-Method Header Mismatch",
    description:
      "An Mcp-Method header disagreeing with the body method is rejected with HTTP 400 and JSON-RPC -32020.",
  },
  "modern-name-header-mismatch": {
    title: "Mcp-Name Header Mismatch",
    description:
      "An Mcp-Name header disagreeing with the body target is rejected with HTTP 400 and JSON-RPC -32020.",
  },
  "modern-param-header-base64-decoded": {
    title: "Base64 Mcp-Param Header Decoded",
    description:
      "A Base64 Mcp-Param header (=?base64?…?=) is decoded before the server compares it with the body, so a correctly encoded value is accepted.",
  },
  "modern-param-header-mismatch": {
    title: "Mcp-Param Header Mismatch",
    description:
      "An Mcp-Param header disagreeing with the body argument is rejected with HTTP 400 and JSON-RPC -32020.",
  },
  "modern-param-header-missing-rejected": {
    title: "Missing Mcp-Param Header Rejected",
    description:
      "A tools/call whose Mcp-Param header is missing while the body has the value is rejected with HTTP 400 and JSON-RPC -32020.",
  },
  "modern-missing-name-header-error-code": {
    title: "Missing Mcp-Name Header Error Code",
    description:
      "The server answers JSON-RPC error -32020 when a tool call arrives without the Mcp-Name header.",
  },
  "modern-param-header-not-expected-when-absent": {
    title: "No Mcp-Param Header for Absent Arguments",
    description:
      "The server does not reject a tool call for omitting an Mcp-Param header when its argument is omitted or null.",
  },
  "progress-values-increase": {
    title: "Progress Values Increase",
    description:
      "Each progress notification for a request carries a higher progress value than the one before.",
  },
  "progress-token-from-active-request": {
    title: "Progress Token From Active Request",
    description:
      "Every progress notification uses a progress token that an open request gave.",
  },
  "progress-only-while-in-progress": {
    title: "Progress Only While In Progress",
    description:
      "Progress notifications for a tool call stop once the server answers it.",
  },
  "modern-param-header-mismatch-rejected": {
    title: "Mismatched Mcp-Param Header Refused",
    description:
      "The server refuses a tools/call whose Mcp-Param header does not match the same argument in the body.",
  },
  "modern-unsupported-version-error": {
    title: "Unsupported Envelope Version",
    description:
      "An unsupported envelope protocol version is rejected with HTTP 400 and JSON-RPC -32022, whose data names the supported versions and the requested one.",
  },
  "modern-missing-method-header-rejected": {
    title: "Missing Mcp-Method Header Rejected",
    description:
      "A request that omits the required Mcp-Method header is rejected with HTTP 400 and JSON-RPC -32020.",
  },
  "modern-missing-name-header-status": {
    title: "Missing Mcp-Name Header Answers 400",
    description:
      "The server answers HTTP 400 Bad Request when it refuses a tool call that has no Mcp-Name header.",
  },
  "modern-missing-version-header-rejected": {
    title: "Missing MCP-Protocol-Version Header Rejected",
    description:
      "A request with no MCP-Protocol-Version header is refused with HTTP 400 and the HeaderMismatch error (-32020), unless the server still serves clients older than 2025-06-18.",
  },
  "modern-missing-envelope-status-400": {
    title: "Missing _meta Fields Get HTTP 400",
    description:
      "A request that lacks a required _meta field is refused with HTTP 400 Bad Request.",
  },
  "modern-missing-client-capabilities-rejected": {
    title: "Missing Client Capabilities Rejected",
    description:
      "A request with no client capabilities in its _meta is refused with the Invalid params error (-32602).",
  },
  "modern-missing-meta-rejected": {
    title: "Missing _meta Rejected",
    description:
      "A request with no _meta is refused with the Invalid params error (-32602).",
  },
  "modern-missing-protocol-version-rejected": {
    title: "Missing Protocol Version In _meta Rejected",
    description:
      "A request with no protocol version in its _meta is refused with the Invalid params error (-32602).",
  },
  "modern-header-names-case-insensitive": {
    title: "Header Names Are Case-Insensitive",
    description:
      "The SEP-2243 standard headers are accepted under any case, as RFC 9110 field names require.",
  },
  "modern-undeclared-capability-error": {
    title: "Undeclared Client Capability",
    description:
      "A server that needs an undeclared client capability for input_required answers JSON-RPC -32021.",
  },
  "modern-input-requests-known-kinds": {
    title: "Input Requests Known Kinds",
    description:
      "Each inputRequests value in an input_required answer is an elicitation/create, sampling/createMessage or roots/list request.",
  },
  "modern-server-requests-use-mrtr": {
    title: "Server Asks For Input Inside Its Answer",
    description:
      "When a tool needs input, the server asks inside an input_required answer and never sends its own request while answering.",
  },
  "modern-input-request-keys-unique": {
    title: "Input Request Keys Are Unique",
    description:
      "When a tool needs input, each question in the server's input_required answer has its own key, never one used twice.",
  },
  "modern-removed-methods-not-found": {
    title: "Removed Methods Rejected",
    description:
      "Methods removed by the 2026 revision answer JSON-RPC -32601 with HTTP 404.",
  },
  "modern-resource-not-found-invalid-params": {
    title: "Resource Not Found",
    description:
      "Reading an unknown resource answers with JSON-RPC error -32602.",
  },
  "modern-resource-read-no-empty-contents": {
    title: "No Empty Contents For A Missing Resource",
    description:
      "Reading a non-existent resource never answers with an empty contents array, which cannot be told apart from an existing but empty resource.",
  },
  "modern-tool-output-schema-conformant": {
    title: "Tool Output Schema Honored",
    description:
      "For every operator-supplied fixture call whose tool declares an outputSchema, the result's structuredContent validates against that schema.",
  },
  "modern-logs-require-log-level": {
    title: "Logs Require A Log Level",
    description:
      "No log notifications are emitted for a request that carried no modern log level.",
  },
  "modern-stream-notifications-relate-to-request": {
    title: "Stream Notifications Belong To The Request",
    description:
      "While answering a request over a stream, the server does not send notifications that belong elsewhere: a tool, prompt or resource list change, a resource update, or progress for another request.",
  },
  "modern-subscription-ack-precedes-notifications": {
    title: "Subscription Acknowledgement Ordering",
    description:
      "A subscriptions/listen stream acknowledges before it sends any other message carrying the subscription's ID.",
  },
  "modern-subscription-filter-and-tagging": {
    title: "Subscription Filtering And Tagging",
    description:
      "A subscription emits only the requested notification types and tags every message with the subscription id.",
  },
  "modern-no-requests-on-listen-stream": {
    title: "No Server Requests On Subscription Streams",
    description:
      "A subscriptions/listen stream carries notifications and its closing result, never a request from the server.",
  },
  "wire-schema-valid": {
    title: "Wire Schema Valid",
    description:
      "Every JSON-RPC message the run observed validates against the protocol revision's published JSON Schema, with responses graded against their method's result definition.",
  },
} as const satisfies Record<MCPCheckId, ConformanceCheckInfo>;

/** MCP Apps suite. Keys follow `MCP_APPS_CHECK_IDS` order. */
export const APPS_CHECK_CATALOG = {
  "ui-tool-metadata-valid": {
    title: "UI Tool Metadata Valid",
    description:
      "Tools with UI metadata use a ui:// resource URI and valid visibility values.",
  },
  "ui-listed-resources-valid": {
    title: "Listed UI Resources Valid",
    description:
      "UI resources returned by resources/list use ui:// URIs and the MCP Apps HTML MIME type.",
  },
  "ui-resources-readable": {
    title: "UI Resources Readable",
    description:
      "Every UI resource referenced by a tool or listed by the server can be fetched with resources/read.",
  },
  "ui-resource-mime-type-valid": {
    title: "UI Resource MIME Type Valid",
    description:
      "The content resources/read returns for a UI resource uses the text/html;profile=mcp-app MIME type.",
  },
  "ui-resource-contents-valid": {
    title: "UI Resource Contents Valid",
    description:
      "Each UI resource read returns exactly one content entry for its URI, carrying a valid HTML5 document as text or as a base64 blob.",
  },
  "ui-resource-meta-valid": {
    title: "UI Resource Metadata Valid",
    description:
      "UI resource metadata uses valid csp, permissions, domain, and prefersBorder shapes.",
  },
  "ui-tool-result-content-present": {
    title: "UI Tool Result Has Content",
    description:
      "A tool that shows a UI still returns at least one content item in its result.",
  },
} as const satisfies Record<MCPAppsCheckId, ConformanceCheckInfo>;

/** Tasks suite. Keys follow `MCP_TASKS_CHECK_IDS` order. */
export const TASKS_CHECK_CATALOG = {
  "tasks-result-type-discipline": {
    title: "Result Type Discipline",
    description:
      'A task-eligible tools/call returns either a normal tool result or a flat CreateTaskResult with resultType "task" and a server-generated taskId.',
  },
  "tasks-created-task-readable": {
    title: "Created Task Is Readable Right Away",
    description:
      "The server returns a new task only once tasks/get can read it. A tasks/get sent right after the task is created gets the task.",
  },
  "tasks-undeclared-creation-refused": {
    title: "Undeclared Task Creation Refused",
    description:
      "On the extension wire, a tools/call that did not carry the extension declaration must not come back as a CreateTaskResult: the server either answers normally or rejects with -32021.",
  },
  "tasks-undeclared-capability-rejected": {
    title: "Undeclared Capability Rejected",
    description:
      "tasks/get, tasks/update, tasks/cancel and a task-filtered subscriptions/listen sent WITHOUT the extension declaration must each be rejected with -32021 (Missing Required Client Capability).",
  },
  "tasks-ttl-shape": {
    title: "TTL And Poll Interval Shapes",
    description:
      "Task TTL and poll interval use the era-native shapes: `ttlMs: number|null` / `pollIntervalMs` on the extension, `ttl: number|null` / `pollInterval` on the legacy wire.",
  },
  "tasks-inline-result": {
    title: "Completed Task Carries Its Result",
    description:
      "A completed task exposes its result the era-native way: inline on the extension's tasks/get, via tasks/result on the legacy wire.",
  },
  "tasks-mcp-name-routing": {
    title: "Mcp-Name Task Routing",
    description:
      "Over HTTP, tasks/get is sent with Mcp-Name set to the task id (captured off the fetch seam) and accepted by the server.",
  },
  "tasks-invalid-task-id-rejected": {
    title: "Invalid Task Id Rejected",
    description:
      "A task id the server never issued is rejected with -32602 (Invalid params). On 2025-11-25 that is required on tasks/get, tasks/result and tasks/cancel. On the extension it is required on tasks/get, and on tasks/update and tasks/cancel it is a SHOULD, reported as advice.",
  },
  "tasks-status-payload-shape": {
    title: "Status Payload Shape",
    description:
      "Each observed task status carries the payload its status requires: `result` on completed, `error` on failed, `inputRequests` on input_required.",
  },
  "tasks-get-status-valid": {
    title: "Task Read Includes A Valid Status",
    description:
      "Every tasks/get answer includes the task's status, and it is one of working, input_required, completed, failed or cancelled.",
  },
  "tasks-cancel-ack-shape": {
    title: "Cancel Acknowledged With An Empty Result",
    description:
      "tasks/cancel is acknowledged with an empty result rather than a task state, and the task's observable status is allowed to remain non-terminal afterwards.",
  },
  "tasks-update-ack-shape": {
    title: "Update Acknowledged With An Empty Result",
    description:
      'tasks/update answering a task\'s input_required is acknowledged with an empty result carrying resultType "complete"; the task is not required to reach a terminal status afterwards.',
  },
  "tasks-input-requests-complete": {
    title: "Input Requests Listed While Waiting For Input",
    description:
      "A task that is waiting for input lists the requests it is waiting on. An input_required task with no inputRequests, or an empty one, fails.",
  },
  "tasks-input-request-key-not-reused": {
    title: "Answered Input Request Key Not Reused",
    description:
      "After the answer to an input request is delivered, the server does not ask a new question under the same key.",
  },
  "tasks-input-request-key-one-request": {
    title: "Input Request Key Keeps One Request",
    description:
      "While a task waits for input, each key in inputRequests holds the same request on every tasks/get. The server does not use one key for two different requests.",
  },
  "tasks-input-request-keys-unique": {
    title: "Input Request Keys Stay Unique For The Whole Task",
    description:
      "Each key in a task's inputRequests is used for one request over the task's lifetime. It never holds a different request, and it never comes back after its answer is delivered.",
  },
  "tasks-ttl-integer-shape": {
    title: "TTL And Poll Interval Are Integers",
    description:
      "The task's TTL and poll interval are integer milliseconds, as each wire's schema types them: ttl and pollInterval on 2025-11-25, ttlMs and pollIntervalMs on the extension.",
  },
  "tasks-undeclared-capability-names-requirements": {
    title: "Undeclared Capability Error Names What Is Missing",
    description:
      "A -32021 rejection carries error.data.requiredCapabilities naming the capability the client failed to declare.",
  },
  "tasks-partial-update-keeps-unanswered": {
    title: "Partial Answer Keeps Unanswered Requests",
    description:
      "After a client answers only some of a task's input requests, the task still lists the unanswered ones in inputRequests while it waits for them.",
  },
  "tasks-listen-no-progress-or-log": {
    title: "No Progress Or Logs On A Task's Listen Stream",
    description:
      "The server sends no progress or log notifications on a subscriptions/listen stream opened for a task.",
  },
  "tasks-undeclared-unknown-task-rejected": {
    title: "Undeclared Request For An Unknown Task Rejected",
    description:
      "tasks/get, tasks/update and tasks/cancel sent WITHOUT the extension declaration for a task id the server never issued must be rejected with -32021 (Missing Required Client Capability) on HTTP 400. tasks/get may answer -32602 instead: the extension makes both errors a MUST there and does not order them. On tasks/update and tasks/cancel -32602 is only a SHOULD, so -32021 is required.",
  },
} as const satisfies Record<MCPTasksCheckId, ConformanceCheckInfo>;

/**
 * Protocol suite advice (the readiness channel). Keys follow
 * `MCP_READINESS_IDS` order. The titles ARE the canonical strings:
 * `mcp-conformance/readiness.ts` reads each warning's title from here.
 */
export const READINESS_CATALOG = {
  "readiness-tool-order-deterministic": {
    title: "Deterministic Tool Order",
    description:
      "tools/list returns the tools in the same order on every call.",
  },
  "readiness-deprecated-feature-use": {
    title: "Deprecated Feature Use",
    description:
      "The server does not rely on features or revisions that newer ones replaced.",
  },
  "readiness-session-termination": {
    title: "Explicit Session Termination",
    description:
      "A DELETE ends the session or gets 405. A 2026-07-28 server answers stray GET and DELETE with 405.",
  },
  "readiness-server-identity": {
    title: "Server Identity",
    description:
      "Results carry the server's name and version, so a client can show which server answered.",
  },
  "readiness-no-session-id": {
    title: "No Session Id",
    description:
      "A 2026-07-28 server sends no Mcp-Session-Id: that revision has no protocol-level sessions.",
  },
  "readiness-tool-name-conventions": {
    title: "Tool Name Conventions",
    description:
      "Tool names are unique and 1 to 128 characters of A-Z, a-z, 0-9, underscore, hyphen, or dot.",
  },
  "readiness-log-level-filtering": {
    title: "Log Level Filtering",
    description:
      "A tool called at a log level sends logs at or above that level.",
  },
  "readiness-subscription-graceful-close": {
    title: "Subscription Graceful Close",
    description:
      "The server should send a final result before it closes a subscription.",
  },
} as const satisfies Record<MCPReadinessId, ConformanceCheckInfo>;

/** Tasks suite advice. Keys follow `MCP_TASKS_READINESS_IDS` order. */
export const TASKS_READINESS_CATALOG = {
  "tasks-readiness-failed-status-message": {
    title: "Failed Task Status Message",
    description:
      "A failed task carries a statusMessage that says why it failed.",
  },
  "tasks-readiness-unknown-task-id-mutations": {
    title: "Unknown Task Id On Update And Cancel",
    description:
      "tasks/update and tasks/cancel reject an unknown task id with -32602 (Invalid params).",
  },
} as const satisfies Record<MCPTasksReadinessId, ConformanceCheckInfo>;

/** Apps suite advice. Keys follow `MCP_APPS_READINESS_IDS` order. */
export const APPS_READINESS_CATALOG = {
  "apps-readiness-deprecated-resource-uri": {
    title: "Deprecated ui/resourceUri Field",
    description:
      'UI tools point at their resource with _meta.ui.resourceUri, not the deprecated flat _meta["ui/resourceUri"].',
  },
  "apps-readiness-listed-ui-mime-type": {
    title: "Listed UI Resource mimeType",
    description:
      "A UI resource in resources/list carries mimeType text/html;profile=mcp-app.",
  },
} as const satisfies Record<MCPAppsReadinessId, ConformanceCheckInfo>;

/** OAuth suite advice. Keys follow `MCP_OAUTH_READINESS_IDS` order. */
export const OAUTH_READINESS_CATALOG = {
  "readiness-oauth-iss-advertised": {
    title: "Authorization Response iss",
    description:
      "The authorization server advertises authorization_response_iss_parameter_supported.",
  },
} as const satisfies Record<MCPOAuthReadinessId, ConformanceCheckInfo>;
