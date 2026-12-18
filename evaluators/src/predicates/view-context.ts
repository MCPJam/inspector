import type { IterationTranscript, Predicate } from "./types.js";

type ViewContextPredicate = Extract<Predicate, { type: "viewContextSent" }>;

/** A needle can run to 1000 characters; a reason shows the start of it. */
const MAX_SHOWN_NEEDLE_CHARS = 200;

function shown(needle: string): string {
  return needle.length > MAX_SHOWN_NEEDLE_CHARS
    ? `"${needle.slice(0, MAX_SHOWN_NEEDLE_CHARS)}…"`
    : `"${needle}"`;
}

/**
 * Grades `viewContextSent` against the context each App view added to a model
 * request. A transcript without the channel fails closed: a run that recorded
 * no view context has not shown that any was sent.
 */
export function judgeViewContext(
  predicate: ViewContextPredicate,
  transcript: IterationTranscript,
): { passed: boolean; reason: string } {
  const entries = transcript.viewContext;
  if (entries === undefined) {
    return { passed: false, reason: "this run recorded no view context" };
  }
  const { toolName } = predicate;
  const scope =
    toolName === undefined
      ? entries
      : entries.filter((entry) => entry.toolName === toolName);
  const caseSensitive = predicate.caseSensitive ?? false;
  const needle = caseSensitive
    ? predicate.needle
    : predicate.needle.toLowerCase();
  const from = toolName === undefined ? "" : ` from "${toolName}"`;
  const suffix = caseSensitive ? " (case-sensitive)" : "";
  const hit = scope.some((entry) =>
    (caseSensitive ? entry.text : entry.text.toLowerCase()).includes(needle),
  );
  if (hit) {
    return {
      passed: true,
      reason: `view context${from} contains ${shown(predicate.needle)}${suffix}`,
    };
  }
  const counts = [
    `${entries.length} recorded`,
    ...(toolName === undefined ? [] : [`${scope.length}${from}`]),
    ...(scope.some((entry) => entry.truncated)
      ? [`${scope.filter((entry) => entry.truncated).length} cut short`]
      : []),
  ];
  return {
    passed: false,
    reason: `no view context${from} contains ${shown(
      predicate.needle,
    )}${suffix} (${counts.join(", ")})`,
  };
}
