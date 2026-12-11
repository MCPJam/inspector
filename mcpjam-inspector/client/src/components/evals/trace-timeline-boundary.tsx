import { Suspense, type ReactNode } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { ErrorCard } from "@/components/ui/error-card";
import {
  isModuleLoadError,
  MODULE_LOAD_ERROR_COPY,
} from "@/lib/module-load-error";

/**
 * Loads the lazy timeline and keeps a failed load inside the trace panel. A
 * tab from before a deploy asks for a timeline chunk that no longer exists.
 * Without this boundary that rejection reaches the route error screen and
 * replaces the whole app.
 */
export function TraceTimelineBoundary({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary
      name="trace_timeline"
      fallback={({ error, reset }) => (
        <TraceTimelineError error={error} onRetry={reset} />
      )}
    >
      <Suspense
        fallback={
          <div className="flex justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        }
      >
        {children}
      </Suspense>
    </ErrorBoundary>
  );
}

function TraceTimelineError({
  error,
  onRetry,
}: {
  error: Error | null;
  onRetry: () => void;
}) {
  // React.lazy keeps the rejected import, so only a reload can fetch the
  // current build's chunk.
  if (isModuleLoadError(error)) {
    return (
      <EmptyState
        icon={RefreshCw}
        title={MODULE_LOAD_ERROR_COPY.title}
        description={MODULE_LOAD_ERROR_COPY.description}
        className="py-8"
      >
        <Button
          type="button"
          variant="outline"
          onClick={() => window.location.reload()}
        >
          {MODULE_LOAD_ERROR_COPY.actionLabel}
        </Button>
      </EmptyState>
    );
  }
  return (
    <div className="p-4">
      <ErrorCard error={error} onRetry={onRetry} />
    </div>
  );
}
