import { useCallback, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "@/lib/toast";
import { copyToClipboard } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

interface CopyableCodeBlockProps {
  code: string;
  copyLabel: string;
  className?: string;
  codeClassName?: string;
  preClassName?: string;
  maxHeight?: string;
  toolbarLabel?: string;
  actions?: ReactNode;
  onCopySuccess?: () => void;
  /** Prevent session replay from recording credentials rendered in the block. */
  sensitive?: boolean;
  /** Grow the code area to fill a flex parent (e.g. modal tab panel) instead of capping height. */
  fillHeight?: boolean;
}

export function CopyableCodeBlock({
  code,
  copyLabel,
  className,
  codeClassName,
  preClassName,
  maxHeight,
  toolbarLabel,
  actions,
  onCopySuccess,
  sensitive = false,
  fillHeight = false,
}: CopyableCodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    const ok = await copyToClipboard(code);
    if (ok) {
      toast.success("Copied to clipboard");
      onCopySuccess?.();
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } else {
      toast.error("Could not copy");
    }
  }, [code, onCopySuccess]);

  return (
    <div
      className={cn(
        "overflow-hidden rounded-lg border border-border bg-muted/30",
        fillHeight && "flex min-h-0 flex-1 flex-col",
        sensitive && "ph-no-capture rr-block",
        className,
      )}
      data-ph-no-capture={sensitive ? true : undefined}
    >
      {toolbarLabel ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-muted/50 px-3 py-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            {toolbarLabel}
          </span>
          <div className="flex items-center gap-1">
            {actions}
            <button
              type="button"
              onClick={handleCopy}
              aria-label={copyLabel}
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {copied ? (
                <Check className="h-4 w-4 text-success" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      ) : null}
      <div
        className={cn(
          !toolbarLabel && "flex items-start gap-2",
          fillHeight && "flex min-h-0 flex-1",
          fillHeight && toolbarLabel && "flex-col",
        )}
      >
        <pre
          className={cn(
            "min-w-0 flex-1 overflow-auto py-3.5 text-left font-mono text-[11px] leading-relaxed text-foreground sm:text-xs",
            fillHeight ? "min-h-0" : "max-h-[min(420px,55vh)]",
            toolbarLabel ? "px-4" : "pl-4 pr-1",
            preClassName,
          )}
          style={maxHeight ? { maxHeight } : undefined}
          tabIndex={0}
        >
          <code className={codeClassName}>{code}</code>
        </pre>
        {!toolbarLabel ? (
          <button
            type="button"
            onClick={handleCopy}
            aria-label={copyLabel}
            className="mr-2 mt-2 shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {copied ? (
              <Check className="h-4 w-4 text-success" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
          </button>
        ) : null}
      </div>
    </div>
  );
}
