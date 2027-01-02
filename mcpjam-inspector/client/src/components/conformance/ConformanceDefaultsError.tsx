import { Button } from "@mcpjam/design-system/button";
export function ConformanceDefaultsError({
  message = "Could not load your saved inputs. Try again.",
  onRetry,
}: {
  message?: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-center gap-3 px-8 py-3 text-sm text-destructive"
    >
      {message}
      <Button variant="outline" size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}
