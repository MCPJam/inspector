export type JudgeEvidenceChange = {
  item: string;
  action: "omitted" | "shortened";
  reason: "widget_html" | "context_limit" | "unsupported_media";
  originalBytes: number;
  sentBytes: number;
};

type Row = Record<string, unknown>;
type Evidence = {
  trace: Row;
  artifacts?: { sourceId: string; modality: string }[];
  changes?: JudgeEvidenceChange[];
};
const encoder = new TextEncoder();
const bytes = (value: string) => encoder.encode(value).length;

function row(value: unknown): value is Row {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function rows(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function htmlOmission(
  index: number,
  originalBytes: number
): JudgeEvidenceChange {
  return {
    item: "widgetSnapshots[" + index + "]",
    action: "omitted",
    reason: "widget_html",
    originalBytes,
    sentBytes: 0,
  };
}

function protectedReferences(trace: Row) {
  const turns = row(trace.recordedContext)
    ? rows(trace.recordedContext.turnTraces)
    : [];
  return new Set([
    trace.videoBlobId,
    ...rows(trace.widgetSnapshots)
      .filter(row)
      .map((s) => s.toolInputBlobId),
    ...turns.filter(row).map((t) => t.evidenceBlobId),
    ...[
      ...rows(trace.widgetRenderObservations),
      ...rows(trace.browserInteractionSteps),
    ]
      .filter(row)
      .map((s) => s.screenshotBlobId),
  ]);
}

// Local collectors may already have resolved the authorized snapshot references.
export function omitResolvedWidgetHtml<T extends Evidence>(evidence: T): T {
  const { trace } = evidence;
  if (!Array.isArray(trace.widgetSnapshots)) return evidence;
  const texts = row(trace.resolvedArtifactText)
    ? { ...trace.resolvedArtifactText }
    : {};
  const changes = [...(evidence.changes ?? [])];
  const snapshots = rows(trace.widgetSnapshots).map((snapshot, index) => {
    if (!row(snapshot) || typeof snapshot.widgetHtml !== "string")
      return snapshot;
    const { widgetHtml, ...rest } = snapshot;
    changes.push(htmlOmission(index, bytes(widgetHtml)));
    return rest;
  });
  const io = protectedReferences(trace);
  for (const snapshot of snapshots)
    if (row(snapshot)) io.add(snapshot.toolOutputBlobId);
  for (const [index, snapshot] of snapshots.entries()) {
    const id = row(snapshot) && snapshot.widgetHtmlBlobId;
    if (typeof id !== "string" || io.has(id)) continue;
    const text = texts[id];
    if (typeof text !== "string") continue;
    changes.push(htmlOmission(index, bytes(text)));
    delete texts[id];
  }
  if (changes.length === (evidence.changes?.length ?? 0)) return evidence;
  const next: Row = { ...trace, widgetSnapshots: snapshots };
  if (Object.keys(texts).length) next.resolvedArtifactText = texts;
  else if (row(trace.resolvedArtifactText)) delete next.resolvedArtifactText;
  return { ...evidence, trace: next, changes };
}

function failed(value: unknown): boolean {
  return (
    row(value) &&
    (value.isError === true ||
      value.error != null ||
      value.errorSource != null ||
      value.status === "error" ||
      value.status === "failed" ||
      value.state === "output-error" ||
      value.type === "error" ||
      value.success === false ||
      value.errorText != null ||
      value.type === "error-text" ||
      value.type === "error-json" ||
      value.type === "execution-denied")
  );
}

type Candidate = {
  id: unknown;
  item: string;
  text: string;
  size: number;
  replace: (value: string) => void;
  restore: () => void;
};

function resultKeys(part: Row) {
  const fields = ["output", "result", "response"];
  for (const key of ["text", "content"])
    if (typeof part[key] === "string") fields.push(key);
  return fields.filter((key) => part[key] != null);
}

function hasError(value: unknown): boolean {
  return failed(value) || (row(value) && failed(value.value));
}

function results(trace: Row, needCuts: boolean) {
  const candidates: Candidate[] = [];
  const errors = new Set<unknown>();
  const calls = new Set<unknown>();
  for (const span of rows(trace.spans))
    if (row(span) && failed(span) && span.toolCallId)
      errors.add(span.toolCallId);
  const parts: { part: Row; path: string; id: unknown }[] = [];
  const messages = rows(trace.messages).map((message, i) => {
    if (
      !row(message) ||
      (message.role !== "tool" && message.role !== "assistant") ||
      !Array.isArray(message.content)
    )
      return message;
    const content = message.content.map((raw: unknown, j: number) => {
      if (
        !row(raw) ||
        (raw.type !== "tool-result" && raw.type !== "tool_result")
      )
        return raw;
      const path = "messages[" + i + "].content[" + j + "]";
      const id = raw.toolCallId ?? raw.id;
      const part = { ...raw };
      const identity = typeof id === "string" && id ? id : part;
      const keys = resultKeys(part);
      if (
        hasError(message) ||
        failed(part) ||
        keys.some((k) => hasError(part[k]))
      )
        errors.add(identity);
      if (Array.isArray(raw.content)) {
        part.content = raw.content.map((block: unknown, index: number) => {
          if (!row(block)) return block;
          if (hasError(block)) errors.add(identity);
          if (block.type !== "text" || typeof block.text !== "string")
            return block;
          calls.add(identity);
          const next = { ...block };
          if (needCuts)
            parts.push({
              part: next,
              path: path + ".content[" + index + "]",
              id: identity,
            });
          return next;
        });
      }
      if (keys.length) calls.add(identity);
      if (needCuts) parts.push({ part, path, id: identity });
      return part;
    });
    return { ...message, content };
  });
  const edits: Row = {};
  if (needCuts && row(trace.resolvedArtifactText)) {
    const texts = { ...trace.resolvedArtifactText };
    edits.resolvedArtifactText = texts;
    const protectedIds = protectedReferences(trace);
    // Never cut a blob shared with another call or another kind of evidence.
    const owners = new Map<string, unknown>();
    const snapshots = rows(trace.widgetSnapshots);
    for (const snap of snapshots) {
      if (!row(snap)) continue;
      protectedIds.add(snap.widgetHtmlBlobId);
      const blob = snap.toolOutputBlobId;
      if (typeof blob !== "string") continue;
      if (owners.has(blob) && owners.get(blob) !== snap.toolCallId)
        protectedIds.add(blob);
      owners.set(blob, snap.toolCallId);
      if (failed(snap)) errors.add(snap.toolCallId);
    }
    for (const [index, snap] of snapshots.entries()) {
      if (!row(snap)) continue;
      const { toolOutputBlobId: blob, toolCallId: id } = snap;
      if (
        typeof blob !== "string" ||
        typeof id !== "string" ||
        !calls.has(id) ||
        !owners.delete(blob)
      )
        continue;
      const text = texts[blob];
      if (typeof text !== "string") continue;
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        value = text;
      }
      if (hasError(value)) errors.add(id);
      if (protectedIds.has(blob) || bytes(text) <= 192) continue;
      candidates.push({
        item: "widgetSnapshots[" + index + "].toolOutputBlobId",
        size: bytes(text),
        text,
        restore() {
          texts[blob] = text;
        },
        replace(next) {
          texts[blob] = next;
        },
        id,
      });
    }
  }

  for (const { part, path, id } of parts) {
    if (errors.has(id)) continue;
    const groups = new Map<string, string[]>();
    for (const key of resultKeys(part)) {
      const value = part[key];
      if (value == null) continue;
      const serialized = JSON.stringify(value);
      const group = groups.get(serialized) ?? [];
      group.push(key);
      groups.set(serialized, group);
    }
    for (const keys of groups.values()) {
      const original = part[keys[0]];
      const wrapper =
        row(original) &&
        (original.type === "text" ||
          original.type === "json" ||
          original.type === "content") &&
        "value" in original
          ? original
          : undefined;
      const payload = wrapper ? wrapper.value : original;
      if (payload == null) continue;
      const text =
        typeof payload === "string" ? payload : JSON.stringify(payload);
      const size = bytes(text);
      // A cut must save more than the disclosure and marker it adds.
      if (size * keys.length <= 192) continue;
      candidates.push({
        id,
        item: path + "." + keys.join("+"),
        text,
        size,
        restore() {
          for (const key of keys) part[key] = original;
        },
        replace(value) {
          for (const key of keys)
            part[key] = wrapper ? { ...wrapper, value } : value;
        },
      });
    }
  }
  return {
    messages,
    edits,
    candidates: candidates
      .filter((c) => !errors.has(c.id))
      .sort((a, b) => b.size - a.size),
    toolResultCount: calls.size,
  };
}

function cut(candidate: Candidate, length: number) {
  const { text, size, item } = candidate;
  let left = length,
    right = text.length - length;
  if (/[\uD800-\uDBFF]/.test(text[left - 1])) left++;
  if (/[\uDC00-\uDFFF]/.test(text[right])) right--;
  const head = text.slice(0, left),
    tail = text.slice(right);
  const removed = size - bytes(head) - bytes(tail);
  const value = head + "[… " + removed + " bytes removed …]" + tail;
  const sentBytes = bytes(value);
  if (sentBytes >= size) return;
  candidate.replace(value);
  return {
    item,
    action: "shortened" as const,
    reason: "context_limit" as const,
    originalBytes: size,
    sentBytes,
  };
}

export function fitJudgeEvidence<T extends Evidence, R>(
  evidence: T,
  check: (next: T) => R | undefined
) {
  const { trace, artifacts } = evidence;
  const shots = new Set(
    [
      ...rows(trace.widgetRenderObservations),
      ...rows(trace.browserInteractionSteps),
    ]
      .filter(row)
      .map((r) => r.screenshotBlobId)
  );
  const screenshotCount =
    artifacts?.filter((a) => a.modality === "image" && shots.has(a.sourceId))
      .length ?? 0;
  const initial = check(evidence);
  const { messages, edits, candidates, toolResultCount } = results(
    trace,
    !initial
  );
  const counts = { screenshotCount, toolResultCount };
  if (initial) return { evidence, request: initial, ...counts };
  const changes = [...(evidence.changes ?? [])];
  // Find the first prefix of longest results whose minimum excerpts fit.
  // Bisect, never rebuilding once per result.
  let applied = 0;
  let minimumLength = 24;
  function probe(count: number, length = minimumLength) {
    while (applied < count) {
      const minimum = cut(candidates[applied++], minimumLength);
      if (!minimum) return;
      changes.push(minimum);
    }
    while (applied > count) {
      const candidate = candidates[--applied];
      candidate.restore();
      changes.pop();
    }
    const change = cut(candidates[count - 1], length);
    if (!change) return;
    changes[changes.length - 1] = change;
    const next = {
      ...evidence,
      trace: { ...trace, ...edits, messages },
      changes: [...changes],
    };
    const request = check(next);
    return request ? { evidence: next, request, ...counts } : undefined;
  }
  let lo = 0,
    hi = candidates.length;
  if (!hi) return;
  if (!probe(hi)) {
    minimumLength = 1;
    applied = 0;
    changes.length = evidence.changes?.length ?? 0;
    if (!probe(hi)) return;
  }
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (probe(mid)) hi = mid;
    else lo = mid;
  }
  // Retain as much of the last result as possible under both limits.
  let keep = minimumLength,
    end = Math.floor(candidates[hi - 1].text.length / 2);
  for (let i = 0; i < 12 && end - keep > 1; i++) {
    const mid = Math.floor((keep + end) / 2);
    if (probe(hi, mid)) keep = mid;
    else end = mid;
  }
  return probe(hi, keep);
}
