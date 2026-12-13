import { useState } from "react";
import { cn } from "@/lib/utils";
import { getSpinnerAnimationDelay } from "./LoadingScreen";

// Fast loads never show the spinner; it fades in once the page is this slow.
const SHOW_AFTER_MS = 1000;

export default function CaniuseLoadingScreen() {
  const [delays] = useState(() => ({
    // Measured from navigation so a remounted loader doesn't restart the wait.
    reveal: Math.max(0, SHOW_AFTER_MS - performance.now()),
    spin: getSpinnerAnimationDelay(),
  }));

  return (
    <div className="flex min-h-screen items-center justify-center bg-black">
      <div
        role="status"
        className={cn(
          delays.reveal > 0 && "animate-in fade-in fill-mode-both duration-300",
        )}
        style={
          delays.reveal > 0
            ? { animationDelay: `${delays.reveal}ms` }
            : undefined
        }
      >
        <div
          aria-hidden="true"
          className="size-6 animate-spin rounded-full border-2 border-white/15 border-t-white/70"
          style={{ animationDelay: delays.spin }}
        />
        <span className="sr-only">Loading</span>
      </div>
    </div>
  );
}
