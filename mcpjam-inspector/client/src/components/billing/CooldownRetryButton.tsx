import { useState, useSyncExternalStore } from "react";
import { Button } from "@mcpjam/design-system/button";
import {
  formatWaitDuration,
  getSecondClockSnapshot,
  subscribeSecondClock,
} from "@/shared/limit-refusal";

export interface CooldownRetryButtonProps {
  retryAfterMs: number;
  onRetry: () => void;
  label?: string;
  size?: "sm" | "default";
  variant?: "default" | "outline" | "secondary";
  paused?: boolean;
  className?: string;
}

const noopSubscribe = () => () => {};

/**
 * Shared cooldown retry button (BA-102 / BA-104).
 * Stays disabled with a live countdown until `retryAfterMs` elapses.
 */
export function CooldownRetryButton({
  retryAfterMs,
  onRetry,
  label = "Try again",
  size = "sm",
  variant = "outline",
  paused = false,
  className,
}: CooldownRetryButtonProps) {
  const [deadlineSecond] = useState(
    () =>
      Math.floor(Date.now() / 1000) +
      Math.max(0, Math.ceil(retryAfterMs / 1000)),
  );
  const nowSecond = useSyncExternalStore(
    paused || retryAfterMs <= 0 ? noopSubscribe : subscribeSecondClock,
    getSecondClockSnapshot,
    getSecondClockSnapshot,
  );
  const remainingMs =
    retryAfterMs <= 0
      ? 0
      : paused
        ? Math.max(0, retryAfterMs)
        : Math.max(0, (deadlineSecond - nowSecond) * 1000);
  const coolingDown = remainingMs > 0;

  return (
    <Button
      type="button"
      size={size}
      variant={variant}
      disabled={coolingDown}
      onClick={onRetry}
      className={className}
    >
      {coolingDown ? `${label} in ${formatWaitDuration(remainingMs)}` : label}
    </Button>
  );
}
