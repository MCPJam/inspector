import type { EvalTraceSpan } from "@/shared/eval-trace";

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
      const id = action.widgetId ?? span.toolCallId;
      if (!id) continue;
      const lines = notes.get(id) ?? [];
      lines.push(`App: ${action.toolName}. ${explanation}`);
      notes.set(id, lines);
    }
  }
  return notes;
}
