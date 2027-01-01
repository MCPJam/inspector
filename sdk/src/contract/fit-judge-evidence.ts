import {
  type Candidate,
  encodedBytes,
  results,
  protectedReferences,
} from "./judgeResults.lib.js";
export type JudgeEvidenceChange = {
  item: string;
  action: "omitted" | "shortened";
  reason: "widget_html" | "context_limit" | "unsupported_media";
  originalBytes: number;
  sentBytes: number;
  /** Persisted only. UTF-16 units per end before surrogate adjustment. */
  keepPerEnd?: number;
  usedScreenshots?: boolean;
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

export function cut(candidate: Candidate, length: number) {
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

export function fitJudgeEvidence<T extends Evidence, R extends object>(
  evidence: T,
  check: (next: T) => R | "wire" | "prompt"
) {
  const { trace, artifacts } = evidence;
  const images = new Set(
    artifacts?.filter((a) => a.modality === "image").map((a) => a.sourceId)
  );
  const shots = new Set<unknown>();
  const photographed = new Set<string>();
  for (const observation of [
    ...rows(trace.widgetRenderObservations),
    ...rows(trace.browserInteractionSteps),
  ]) {
    if (
      !row(observation) ||
      typeof observation.screenshotBlobId !== "string" ||
      !images.has(observation.screenshotBlobId)
    )
      continue;
    shots.add(observation.screenshotBlobId);
    if (typeof observation.toolCallId === "string" && observation.toolCallId)
      photographed.add(observation.toolCallId);
  }
  const screenshotCount =
    artifacts?.filter((a) => a.modality === "image" && shots.has(a.sourceId))
      .length ?? 0;
  const widgets = rows(trace.widgetSnapshots);
  function manifestChange(change: JudgeEvidenceChange) {
    if (change.reason !== "widget_html") return change;
    const index = /^widgetSnapshots\[(\d+)\]$/.exec(change.item)?.[1];
    const widget = widgets[Number(index)];
    if (
      !row(widget) ||
      typeof widget.toolCallId !== "string" ||
      !widget.toolCallId
    )
      return change;
    return { ...change, usedScreenshots: photographed.has(widget.toolCallId) };
  }
  const initial = check(evidence);
  const {
    messages,
    edits,
    refresh,
    candidates: ranked,
    toolResultCount,
  } = results(trace, typeof initial === "string");
  const counts = { screenshotCount, toolResultCount };
  if (typeof initial !== "string")
    return {
      evidence,
      request: initial,
      changes: evidence.changes?.map(manifestChange),
      ...counts,
    };
  const changes = [...(evidence.changes ?? [])];
  // Find the first prefix of longest results whose minimum excerpts fit.
  // Bisect, never rebuilding once per result.
  // Only the first disclosure opens the array. The full probe pays
  // that fixed cost once; compare marginal costs here.
  function savingCuts(prompt: boolean) {
    return ranked.filter((candidate) => {
      const before = candidate.encodedBytes(prompt);
      const change = cut(candidate, 1);
      if (!change) return false;
      const saved = before - candidate.encodedBytes(prompt);
      candidate.restore();
      return saved > encodedBytes(change, prompt) + 1;
    });
  }
  const wire = new Set(savingCuts(false));
  const prompt = new Set(savingCuts(true));
  let candidates = [...(initial === "wire" ? wire : prompt)];
  let overflow = initial;
  let applied = 0;
  let minimumLength = 1;
  function reset() {
    while (applied) candidates[--applied].restore();
    changes.length = evidence.changes?.length ?? 0;
  }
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
    refresh();
    const next = {
      ...evidence,
      trace: { ...trace, ...edits, messages },
      changes: [...changes],
    };
    const request = check(next);
    if (typeof request === "string") {
      overflow = request;
      return;
    }
    return { evidence: next, request, ...counts };
  }
  function firstFit(lo: number, binding?: typeof overflow) {
    let hi = candidates.length;
    if (hi === lo) return 0;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (probe(mid) || (binding && overflow !== binding)) hi = mid;
      else lo = mid;
    }
    return probe(hi) ? hi : 0;
  }
  // Preserve largest-first order under the binding limit. Only reorder
  // when a tradeoff (e.g. escaped quotes) exhausts the other budget.
  let hi = firstFit(0, initial);
  if (!hi) {
    reset();
    overflow = initial;
    candidates = ranked.filter((c) => wire.has(c) && prompt.has(c));
    hi = firstFit(0);
    if (!hi) {
      const [use, avoid] =
        overflow === "wire" ? [wire, prompt] : [prompt, wire];
      const count = candidates.length;
      for (const c of use) if (!avoid.has(c)) candidates.push(c);
      hi = firstFit(count, overflow);
      if (!hi) return;
    }
  }
  // Expand only after finding the shortest fitting prefix.
  if (hi > 1) {
    reset();
    minimumLength = 24;
    if (!probe(hi, 1)) {
      reset();
      minimumLength = 1;
    }
  }
  // Retain as much of the last result as possible under both limits.
  let keep = probe(hi, 24) ? 24 : 1,
    end = Math.floor(candidates[hi - 1].text.length / 2);
  for (let i = 0; i < 12 && end - keep > 1; i++) {
    const mid = Math.floor((keep + end) / 2);
    if (probe(hi, mid)) keep = mid;
    else end = mid;
  }
  const fitted = probe(hi, keep);
  if (!fitted) return;
  // Positions describe the replay, not the evidence sent to the judge.
  return {
    ...fitted,
    changes: changes.map((change, index) =>
      change.action === "shortened"
        ? {
            ...change,
            keepPerEnd: index === changes.length - 1 ? keep : minimumLength,
          }
        : manifestChange(change)
    ),
  };
}
