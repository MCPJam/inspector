import { useState } from "react";
import { cn } from "@/lib/utils";
import { useSwarmClock } from "@/components/swarms/use-swarm-clock";
import "../thread/parts/chat-motion.css";
import "../thread/parts/reasoning-part.css";

// The grid and its sweep are adapted from Beautiful UI's Loading State
// (https://www.beautifului.dev, MIT License, Copyright (c) 2026 Shane Levine).
const SWEEP_STEP_MS = 90;
/** Each cell's delay, so a chevron travels left to right across a 3x3 grid. */
const CELL_DELAYS_MS = Array.from({ length: 9 }, (_, cell) => {
  const row = Math.floor(cell / 3);
  const column = cell % 3;
  return (column + Math.abs(row - 1)) * SWEEP_STEP_MS;
});

export function formatElapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/**
 * A wait the reader can judge: a moving pixel grid, what is happening, and how
 * long it has taken. The count runs from mount, so a label that changes while
 * the line stays up keeps one total.
 */
export function LoadingLine({
  label,
  className,
}: {
  label: string;
  className?: string;
}) {
  const [startedAt] = useState(() => Date.now());
  const now = useSwarmClock(Number.POSITIVE_INFINITY);
  const elapsedMs = now - startedAt;
  return (
    <span
      role="status"
      data-slot="loading-line"
      className={cn(
        "inline-flex min-h-6 items-center gap-2 text-sm",
        className,
      )}
    >
      <span
        aria-hidden
        className="grid shrink-0 grid-cols-[repeat(3,4px)] gap-[1.5px]"
      >
        {CELL_DELAYS_MS.map((delay, cell) => (
          <span
            key={cell}
            className="chat-pixel size-1 rounded-[1px] bg-primary"
            style={{ animationDelay: `${delay}ms` }}
          />
        ))}
      </span>
      <span className="reasoning-shimmer-text chat-shimmer-brand">{label}</span>
      {/* Hidden from screen readers, which would announce every second. */}
      {elapsedMs >= 1000 && (
        <span aria-hidden className="text-xs tabular-nums">
          {formatElapsed(elapsedMs)}
        </span>
      )}
    </span>
  );
}
