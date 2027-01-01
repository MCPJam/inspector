/** Code-owned names for why a public chat send was refused with 400. */
export const CHAT_SEND_VALIDATION_REASONS = [
  "invalid_body",
  "invalid_field",
  "unknown_field",
  "conflicting_fields",
  "first_turn_target_required",
  "project_required",
  "model_required",
  "model_not_runnable",
  "model_ambiguous",
  "config_on_continuation",
  "host_target_required",
  "no_servers_selected",
  "tool_name_collision",
  "unclassified",
] as const;

export type ChatSendValidationReason =
  (typeof CHAT_SEND_VALIDATION_REASONS)[number];
