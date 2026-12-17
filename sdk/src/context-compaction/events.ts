import type { ContextCompactionTrigger } from "./types.js";

export const CONTEXT_COMPACTION_EVENT_NAME = "context_compaction";
export const CONTEXT_COMPACTION_SPAN_NAME = "Context compaction";

export type ContextCompactionLoop = "hosted" | "in-process" | "sdk";
export type ContextCompactionOutcome = "success" | "failure";

export interface ContextCompactionEvent {
  event: typeof CONTEXT_COMPACTION_EVENT_NAME;
  loop: ContextCompactionLoop;
  trigger: ContextCompactionTrigger;
  model: string;
  messagesCovered: number;
  inputTokensBefore?: number;
  summaryTokens?: number;
  outcome: ContextCompactionOutcome;
}
