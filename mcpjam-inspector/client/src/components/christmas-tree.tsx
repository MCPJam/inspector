// Temporary holiday decoration, like the World Cup ball was. To remove it,
// delete this file, its test, public/christmas_tree.svg and the two
// <ChristmasTree /> usages in components/mcp-sidebar.tsx.

import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * A pixel-art Christmas tree next to the MCP Jam logo. It renders inside the
 * logo's navigation button, so a click shakes the tree and stops propagation
 * instead of navigating. It is hidden from assistive tech so the button keeps
 * its "MCP Jam" name; the shake is a mouse-only flourish. The artwork is a
 * static asset, like the logo, so its colors stay out of the theme tokens.
 */
export function ChristmasTree({ className }: { className?: string }) {
  const [shaking, setShaking] = useState(false);

  return (
    <span
      aria-hidden="true"
      title="Happy holidays from MCPJam."
      onClick={(e) => {
        e.stopPropagation();
        setShaking(true);
      }}
      onAnimationEnd={() => setShaking(false)}
      className={cn(
        "inline-flex origin-bottom cursor-pointer select-none",
        shaking && "xmas-tree--shake",
        className,
      )}
    >
      <style>{`
        @keyframes xmas-tree-shake {
          0%   { transform: rotate(0deg); }
          20%  { transform: rotate(-12deg); }
          40%  { transform: rotate(10deg); }
          60%  { transform: rotate(-6deg); }
          80%  { transform: rotate(3deg); }
          100% { transform: rotate(0deg); }
        }
        .xmas-tree--shake { animation: xmas-tree-shake 0.6s ease-out; }
        @media (prefers-reduced-motion: reduce) {
          .xmas-tree--shake { animation: none; }
        }
      `}</style>
      <img
        src="/christmas_tree.svg"
        alt=""
        draggable={false}
        className="h-4 w-4"
      />
    </span>
  );
}
