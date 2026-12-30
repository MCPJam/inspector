// Fixed labels from eval-run-file.ts. Never include the suite path, case IDs
// or validation text, and keep these labels scoped to the command that owns them.
const EVAL_RUN_ERROR_CODES = new Set([
  "CASE_SYNC_FAILED",
  "NO_ENABLED_CASES",
  "TOOL_POLICY_UNSUPPORTED",
  "REPETITIONS_CAP",
  "SUITE_FILE_INVALID",
  "IMPORT_REFERENCE_UNRESOLVED",
  "IMPORT_APPROVAL_INVALID",
  "IMPORT_APPROVAL_UNMAPPED",
  "CASE_DISABLED",
  "CASE_NOT_IN_FILE",
  "ENVIRONMENT_SERVERS_NOT_OVERRIDABLE",
]);

export function isEvalRunErrorCode(command: string, code: string): boolean {
  return command === "cloud eval run" && EVAL_RUN_ERROR_CODES.has(code);
}
