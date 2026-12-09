import { useState } from "react";
import { ReasoningBlock } from "./reasoning-block";

/**
 * A streamed reasoning part as a ReasoningBlock. The part carries no timing,
 * so the block times itself from when it first saw the part streaming. A part
 * that arrived already done (a reloaded chat) has no duration to show.
 */
export function LiveReasoningBlock({
  text,
  state,
}: {
  text: string;
  state?: "streaming" | "done";
}) {
  const streaming = state === "streaming";
  const [startedAt] = useState(() => (streaming ? Date.now() : undefined));
  const [durationMs, setDurationMs] = useState<number>();

  if (!streaming && startedAt !== undefined && durationMs === undefined) {
    setDurationMs(Date.now() - startedAt);
  }

  const visibleText = text.trim() === "[REDACTED]" ? "" : text;
  if (!streaming && startedAt === undefined && !visibleText.trim()) {
    return null;
  }
  return (
    <ReasoningBlock
      text={visibleText}
      state={streaming ? "streaming" : "done"}
      startedAt={startedAt}
      durationMs={durationMs}
    />
  );
}
