/** The handoff page's frame, and the indicator it shows while it works. */
import { Card, CardContent } from "@mcpjam/design-system/card";

export function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex h-svh flex-col overflow-y-auto bg-background p-4 text-foreground sm:p-8">
      <Card className="mx-auto my-auto w-full max-w-md shrink-0 gap-0 py-0 shadow-none">
        <div className="flex items-center gap-2.5 px-6 pt-6 sm:px-8 sm:pt-8">
          <img src="/mcp_jam.svg" alt="" className="size-7" />
          <span className="text-base font-semibold tracking-tight">MCPJam</span>
        </div>
        <CardContent className="space-y-6 p-6 sm:p-8">{children}</CardContent>
      </Card>
    </main>
  );
}

export function Spinner() {
  return (
    <div
      className="h-5 w-5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground"
      role="status"
      aria-label="Working"
    />
  );
}
