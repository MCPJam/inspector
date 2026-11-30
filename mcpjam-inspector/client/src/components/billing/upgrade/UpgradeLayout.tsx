import type { ReactNode } from "react";

function Logo() {
  return (
    <div className="flex h-8 items-center gap-2 text-base font-semibold">
      <img src="/mcp_jam.svg" alt="" className="size-7 rounded-md" />
      MCPJam
    </div>
  );
}

/**
 * Design B: the page splits in two. Both columns start on the same line (logo
 * row, then headings), and the summary stays put while the form scrolls.
 */
export function UpgradeLayout(props: {
  summary: ReactNode;
  payment: ReactNode;
}) {
  return (
    // The chrome-less outlet clips overflow, so the page owns its scrolling.
    <div className="h-[100dvh] overflow-y-auto bg-background text-foreground">
      <div className="grid min-h-full md:grid-cols-2">
        <aside className="bg-muted/60 px-8 py-10 dark:bg-muted md:border-r md:px-14">
          <div className="mx-auto max-w-md md:sticky md:top-10 md:ml-auto">
            <Logo />
            <div className="mt-6 space-y-8">{props.summary}</div>
          </div>
        </aside>
        <main className="px-8 py-10 md:px-14">
          <div className="mx-auto max-w-md md:mr-auto">
            <div aria-hidden className="hidden h-8 md:block" />
            <div className="mt-6 space-y-6">{props.payment}</div>
          </div>
        </main>
      </div>
    </div>
  );
}
