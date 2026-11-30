import type { ReactNode } from "react";
import {
  AnimatePresence,
  MotionConfig,
  motion,
  useReducedMotion,
} from "framer-motion";
import { cn } from "@mcpjam/design-system/cn";

const GLIDE = { duration: 0.55, ease: [0.22, 1, 0.36, 1] } as const;

function Logo() {
  return (
    <motion.div
      layoutId="upgrade-logo"
      transition={GLIDE}
      className="flex h-8 items-center gap-2 text-base font-semibold"
    >
      <img src="/mcp_jam.svg" alt="" className="size-7 rounded-md" />
      MCPJam
    </motion.div>
  );
}

/**
 * Design B: the page splits in two. Both columns start on the same line (logo
 * row, then headings), and the summary stays put while the form scrolls.
 * `collapsed` drops the summary and glides the payment column to the center;
 * every motion is a transform or opacity, so it stays off the layout thread.
 */
export function UpgradeLayout(props: {
  summary: ReactNode;
  payment: ReactNode;
  collapsed?: boolean;
}) {
  const collapsed = props.collapsed === true;
  // MotionConfig doesn't stop layout animations, so drop the glide here.
  const reduceMotion = useReducedMotion();
  return (
    <MotionConfig reducedMotion="user">
      {/* The chrome-less outlet clips overflow, so the page owns its scrolling. */}
      <motion.div
        layoutScroll
        className="h-[100dvh] overflow-y-auto bg-background text-foreground"
      >
        <div className="relative flex min-h-full flex-col md:flex-row">
          <AnimatePresence initial={false} mode="popLayout">
            {collapsed ? null : (
              <motion.aside
                key="summary"
                exit={{ opacity: 0, x: -32 }}
                transition={GLIDE}
                className="bg-muted/60 px-8 py-10 dark:bg-muted md:w-1/2 md:shrink-0 md:border-r md:px-14"
              >
                <div className="mx-auto max-w-md md:sticky md:top-10 md:ml-auto">
                  <Logo />
                  <div className="mt-6 space-y-8">{props.summary}</div>
                </div>
              </motion.aside>
            )}
          </AnimatePresence>
          <main
            className={cn(
              "flex-1 px-8 py-10 md:px-14",
              collapsed && "md:pt-[12vh]",
            )}
          >
            <motion.div
              layout={reduceMotion ? false : "position"}
              transition={GLIDE}
              className={cn("mx-auto max-w-md", !collapsed && "md:mr-auto")}
            >
              {collapsed ? (
                <Logo />
              ) : (
                <div aria-hidden className="hidden h-8 md:block" />
              )}
              <div className="mt-6 space-y-6">{props.payment}</div>
            </motion.div>
          </main>
        </div>
      </motion.div>
    </MotionConfig>
  );
}
