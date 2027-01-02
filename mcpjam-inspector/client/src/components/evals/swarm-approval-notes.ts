import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { AdaptedTraceResult } from "./trace-viewer-adapter";

// A tool result cannot supply this presentation-only key.
export const approvalNotes = Symbol("swarm approval notes");
const explanation =
  "The simulated user approved this tool earlier in this session.";

export function swarmApprovalNotes(spans: EvalTraceSpan[]) {
  const notes = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const span of spans) {
    const id = span.toolCallId;
    if (span.category !== "tool" || !id) continue;
    if (seen.has(id)) {
      notes.delete(id);
      continue;
    }
    seen.add(id);
    const lines = span.reusedApproval === true ? [explanation] : [];
    if (lines.length) notes.set(id, lines);
  }
  for (const span of spans) {
    for (const action of span.appApprovalReuses ?? []) {
      const id = action.widgetId;
      if (!id) continue;
      const lines = notes.get(id) ?? [];
      lines.push(`The app called ${action.toolName}. ${explanation}`);
      notes.set(id, lines);
    }
  }
  return notes;
}

export function appApprovalSummary(
  spans: EvalTraceSpan[] | undefined,
  messages: AdaptedTraceResult["messages"],
) {
  if (!spans?.some(span => span.appApprovalReuses?.length || span.appApprovalReusesOmitted)) return "";
  const linked = new Set<string>();
  for (const message of messages) {
    for (const part of message.parts) {
      if ("toolCallId" in part && approvalNotes in part) linked.add(part.toolCallId);
    }
  }
  let omitted = 0;
  let unlinked = 0;
  for (const span of spans) {
    omitted += span.appApprovalReusesOmitted ?? 0;
    for (const action of span.appApprovalReuses ?? []) {
      if (!action.widgetId || !linked.has(action.widgetId)) unlinked++;
    }
  }
  return [
    unlinked && `This chat doesn’t show ${unlinked} app ${unlinked === 1 ? "call" : "calls"} that used an earlier approval.`,
    omitted && `We didn’t save approval details for ${omitted} app ${omitted === 1 ? "call" : "calls"}.`,
  ].filter(Boolean).join(" ");
}
