type Row = Record<string, unknown>;
const encoder = new TextEncoder();
const bytes = (value: string) => encoder.encode(value).length;

function row(value: unknown): value is Row {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function rows(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function protectedReferences(trace: Row, includeTurns = true) {
  const turns =
    includeTurns && row(trace.recordedContext)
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

function failed(value: unknown): boolean {
  return (
    row(value) &&
    (value.isError === true ||
      (value.error != null && value.error !== false) ||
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

// Evidence is escaped inside the provider's JSON request. An uploaded
// envelope adds one (occasionally two) JSON string layers before that.
export function encodedBytes(value: unknown, prompt: boolean, depth = 0) {
  let json = JSON.stringify(value);
  for (let i = 0; i < depth; i++) json = JSON.stringify(json);
  json = json.replace(/</g, "\\u003c");
  return bytes(prompt ? json : JSON.stringify(json));
}

export type Candidate = {
  id: unknown;
  item: string;
  text: string;
  size: number;
  encodedBytes: (prompt: boolean) => number;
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

type Entry = {
  part: Row;
  path: string;
  id: unknown;
  name: unknown;
  block?: number;
  depth?: number;
};
function collect(messages: unknown, errors: Set<unknown>, parts: Entry[]) {
  return rows(messages).map((message, i) => {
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

          const next = { ...block };
          parts.push({
            name: raw.toolName,
            block: index,
            part: next,
            path: path + ".content[" + index + "]",
            id: identity,
          });
          return next;
        });
      }
      if (keys.length)
        parts.push({ part, path, id: identity, name: raw.toolName });
      return part;
    });
    return { ...message, content };
  });
}

// Only SDK trace envelopes referenced by a turn may supply copies. Never search
// arbitrary artifact JSON or rewrite unrelated fields with equal text.
function sdkCopies(trace: Row, texts: Row, errors: Set<unknown>) {
  const copies = new Map<unknown, Entry[]>();
  const writers: (() => void)[] = [];
  const excluded = protectedReferences(trace, false);
  for (const s of rows(trace.widgetSnapshots).filter(row)) {
    excluded.add(s.widgetHtmlBlobId);
    excluded.add(s.toolOutputBlobId);
  }
  const turns = row(trace.recordedContext)
    ? rows(trace.recordedContext.turnTraces)
    : [];
  for (const turn of turns) {
    const blob = row(turn) && turn.evidenceBlobId;
    if (typeof blob !== "string" || excluded.has(blob)) continue;
    excluded.add(blob);
    const raw = texts[blob];
    if (typeof raw !== "string") continue;
    let envelope: unknown;
    try {
      envelope = JSON.parse(raw);
    } catch {
      continue;
    }
    const encoded = typeof envelope === "string";
    if (typeof envelope === "string") {
      try {
        envelope = JSON.parse(envelope);
      } catch {
        continue;
      }
    }
    const object = row(envelope) ? envelope : undefined;
    const original = object ? object.messages : envelope;
    if (!Array.isArray(original)) continue;
    for (const span of rows(object?.spans))
      if (row(span) && failed(span)) errors.add(span.toolCallId);
    const entries: Entry[] = [];
    const messages = collect(original, errors, entries);
    for (const entry of entries) {
      const list = copies.get(entry.id) ?? [];
      list.push({ ...entry, depth: encoded ? 2 : 1 });
      copies.set(entry.id, list);
    }
    const unchanged = JSON.stringify(envelope);
    writers.push(() => {
      const next = JSON.stringify(object ? { ...object, messages } : messages);
      texts[blob] =
        next === unchanged ? raw : encoded ? JSON.stringify(next) : next;
    });
  }
  return { copies, refresh: () => writers.forEach((write) => write()) };
}

// App-initiated polls can live only on a browser step. The step's call ID
// belongs to the parent widget, so never join these results to its transcript.
function widgetSteps(steps: unknown[], parts: Entry[]) {
  return steps.map((step, i) => {
    if (!row(step) || !Array.isArray(step.widgetToolCalls)) return step;
    const widgetToolCalls = step.widgetToolCalls.map(
      (call: unknown, j: number) => {
        if (!row(call) || call.ok !== true || failed(call)) return call;
        const result = call.result;
        if (
          !row(result) ||
          hasError(result) ||
          hasError(result.structuredContent) ||
          !Array.isArray(result.content) ||
          result.content.some(hasError)
        )
          return call;
        const content = result.content.map((block: unknown, k: number) => {
          if (
            !row(block) ||
            block.type !== "text" ||
            typeof block.text !== "string"
          )
            return block;
          const part = { ...block };
          parts.push({
            id: call,
            name: call.name,
            block: k,
            part,
            path: `browserInteractionSteps[${i}].widgetToolCalls[${j}].result.content[${k}]`,
          });
          return part;
        });
        return { ...call, result: { ...result, content } };
      }
    );
    return { ...step, widgetToolCalls };
  });
}

export function results(trace: Row, needCuts: boolean) {
  const candidates: Candidate[] = [];
  const errors = new Set<unknown>();
  const calls = new Set<unknown>();
  for (const span of rows(trace.spans))
    if (row(span) && failed(span) && span.toolCallId)
      errors.add(span.toolCallId);

  const parts: Entry[] = [];
  const messages = collect(trace.messages, errors, parts);
  for (const entry of parts) calls.add(entry.id);
  const edits: Row = {};
  if (needCuts && Array.isArray(trace.browserInteractionSteps))
    edits.browserInteractionSteps = widgetSteps(
      trace.browserInteractionSteps,
      parts
    );
  const texts =
    needCuts && row(trace.resolvedArtifactText)
      ? { ...trace.resolvedArtifactText }
      : {};
  const { copies, refresh } = sdkCopies(trace, texts, errors);

  if (needCuts && row(trace.resolvedArtifactText)) {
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
      if (protectedIds.has(blob)) continue;
      candidates.push({
        item: "widgetSnapshots[" + index + "].toolOutputBlobId",
        size: bytes(text),
        encodedBytes: (prompt: boolean) => encodedBytes(texts[blob], prompt),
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

  for (const { part, path, id, name, block } of needCuts ? parts : []) {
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
      const fields = keys.flatMap((key) => [
        { target: part, key, depth: 0 },
        ...(copies.get(id) ?? [])
          .filter(
            (copy) =>
              copy.name === name &&
              copy.block === block &&
              JSON.stringify(copy.part[key]) === JSON.stringify(original)
          )
          .map((copy) => ({ target: copy.part, key, depth: copy.depth })),
      ]);
      candidates.push({
        id,
        item: path + "." + keys.join("+"),
        text,
        size,
        encodedBytes: (prompt: boolean) =>
          fields.reduce(
            (sum, { target, key, depth }) =>
              sum + encodedBytes(target[key], prompt, depth),
            0
          ),
        restore() {
          for (const { target, key } of fields) target[key] = original;
        },
        replace(value) {
          for (const { target, key } of fields)
            target[key] = wrapper ? { ...wrapper, value } : value;
        },
      });
    }
  }
  return {
    messages,
    edits,
    refresh,
    candidates: candidates
      .filter((c) => !errors.has(c.id))
      .sort((a, b) => b.size - a.size),
    toolResultCount: calls.size,
  };
}
