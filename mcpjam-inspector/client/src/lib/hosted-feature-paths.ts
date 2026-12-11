import { HOSTED_MOCK_AUTH_PATH_PATTERNS } from "./hosted-mock-paths";

/**
 * Public-API routes a feature's browser code calls through `authFetch`, kept
 * beside the feature rather than in `session-token.ts`'s own list. Without an
 * entry the browser sends no `Authorization` and the route answers "Bearer
 * token required".
 */
export const HOSTED_FEATURE_AUTH_PATH_PATTERNS = [
  ...HOSTED_MOCK_AUTH_PATH_PATTERNS,
  // "Save as test case" and Record proposing a case from a chat
  // (`propose_eval_case`): the chat's messages and trace, and the project's
  // server names.
  /^\/api\/v1\/chat-sessions\/[^/]+(\/trace)?$/,
  /^\/api\/v1\/projects\/[^/]+\/servers$/,
  // The Reports tab starting a report and answering its checkpoints; approving
  // checkpoint 2 also launches the runs (`components/reports/report-api.ts`).
  /^\/api\/v1\/projects\/[^/]+\/reports(\/[^/]+\/(?:continue|export))?$/,
];
