import { lazy, Suspense, useState } from "react";
import { Maximize2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@/lib/utils";

const JsonPayloadDialog = lazy(() =>
  import("./json-payload-dialog").then(({ JsonPayloadDialog }) => ({
    default: JsonPayloadDialog,
  })),
);

export function JsonFullscreenButton({
  value,
  floating = false,
}: {
  value: unknown;
  floating?: boolean;
}) {
  // Keep the selected snapshot stable while a tool result is streaming.
  const [preview, setPreview] = useState<{
    trigger: HTMLButtonElement;
    payload: unknown;
  } | null>(null);

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        title="View full screen"
        aria-label="Expand JSON"
        aria-haspopup="dialog"
        className={cn(
          "size-7 shrink-0 p-0 text-muted-foreground hover:text-foreground",
          floating &&
            "absolute right-1 top-1 z-30 size-6 bg-background/90 shadow-xs",
        )}
        onClick={(event) => {
          event.stopPropagation();
          setPreview({ trigger: event.currentTarget, payload: value ?? null });
        }}
      >
        <Maximize2 className="size-3.5" />
      </Button>
      {preview && (
        <Suspense fallback={null}>
          <JsonPayloadDialog
            title="JSON"
            {...preview}
            onClose={() => setPreview(null)}
          />
        </Suspense>
      )}
    </>
  );
}
