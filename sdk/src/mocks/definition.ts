/**
 * `@mcpjam/sdk/mocks/definition`: a mock definition's types, its validator,
 * the diff of two versions and a climb's hand-over, without the server that
 * serves one. `@mcpjam/sdk/mocks` pulls in the MCP server runtime, which a
 * browser bundle must not carry.
 */

export * from "./definition-types.js";
export * from "./skill-evidence.js";
export type * from "./auth/types.js";
export {
  validateMockDefinition,
  type MockIssue,
  type MockValidationOptions,
  type MockValidationResult,
} from "./validate-definition.js";
export {
  diffMockDefinitions,
  type MockChange,
  type MockChangeKind,
  type MockChangeTarget,
  type MockFieldChange,
} from "./change-list.js";
export {
  roundChanges,
  serverChanges,
  type RoundFieldChange,
  type ServerChange,
  type ServerListing,
} from "./server-changes.js";
export {
  handOverPrompt,
  handOverRounds,
  type HandOverInput,
  type HandOverRanWith,
  type HandOverRound,
  type HandOverRoundRecord,
  type HandOverRounds,
} from "./hand-over.js";
