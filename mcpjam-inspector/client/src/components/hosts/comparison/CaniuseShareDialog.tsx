import { useCaniuseMode } from "@/lib/use-caniuse-theme";
import type { ThemeMode } from "@/types/preferences/theme";
import { useCallback, useEffect, useState } from "react";
import { cn } from "@mcpjam/design-system/cn";
import { Download, Link2, Share2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@mcpjam/design-system/dialog";
import { Input } from "@mcpjam/design-system/input";
import { buildCaniuseCapabilityPath } from "./caniuse-capability-catalog";
import {
  capabilityClientAction,
  eventsSupportSummary,
  sliceLabel,
  type CapabilityCoverage,
} from "./caniuse-coverage";
import {
  CARD_WIDTH,
  CARD_HEIGHT,
  drawCaniuseReportCard,
} from "./caniuse-report-card";

export function buildCapabilityShareUrl(slug: string, slice: string) {
  const url = new URL(buildCaniuseCapabilityPath(slug), "https://caniuse.dev");
  if (slice && slice !== "any") url.searchParams.set("slice", slice);
  return url.href;
}

export function CaniuseShareDialog({
  title,
  slug,
  slice,
  coverage,
}: {
  title: string;
  slug: string;
  slice: string;
  coverage: CapabilityCoverage;
}) {
  const url = buildCapabilityShareUrl(slug, slice);
  const label = sliceLabel(coverage.eventsMode ?? slice) || (coverage.protocolVersion === "" ? "All versions" : "");
  const post = [
    title,
    label,
    coverage.score === null
      ? "No published client results yet"
      : coverage.eventsMode
        ? eventsSupportSummary(coverage)
        : `${coverage.full} of ${coverage.probed} probed clients ${capabilityClientAction(coverage)}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const draw = useCallback(
    (canvas: HTMLCanvasElement, signal: AbortSignal) =>
      drawCaniuseReportCard(
        canvas,
        title,
        label,
        coverage,
        signal,
        `caniuse.dev${buildCaniuseCapabilityPath(slug)}`,
      ),
    [title, label, coverage, slug],
  );
  return (
    <CaniuseImageShareDialog
      title="Share capability"
      url={url}
      post={post}
      filename={`caniuse-${slug}${slice && slice !== "any" ? `-${slice}` : ""}.png`}
      draw={draw}
    />
  );
}

export function CaniuseImageShareDialog({
  title, url, post, filename, draw, artworkMode = "dark", iconOnly = false,
}: {
  title: string;
  url: string;
  post: string;
  filename: string;
  artworkMode?: ThemeMode;
  draw: (canvas: HTMLCanvasElement, signal: AbortSignal, mode: ThemeMode) => Promise<void>;
  iconOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const mode = useCaniuseMode();
  const [imageState, setImageState] = useState<"loading" | "ready" | "error">("loading");
  const [feedback, setFeedback] = useState("");
  const [showLink, setShowLink] = useState(false);
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const x = new URL("https://x.com/intent/tweet");
  x.search = new URLSearchParams({ text: post, url }).toString();
  const linkedin = new URL("https://www.linkedin.com/sharing/share-offsite/");
  linkedin.searchParams.set("url", url);

  useEffect(() => {
    if (!open || !canvas) return;
    const controller = new AbortController();
    setImageState("loading");
    void draw(canvas, controller.signal, artworkMode).then(
      () => {
        if (!controller.signal.aborted) setImageState("ready");
      },
      () => {
        if (!controller.signal.aborted) setImageState("error");
      },
    );
    return () => controller.abort();
  }, [open, canvas, draw, artworkMode]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setFeedback("Link copied.");
    } catch {
      setShowLink(true);
      setFeedback("Select the link to copy it.");
    }
  }

  function download() {
    canvas?.toBlob((blob) => {
      if (!blob) {
        setFeedback("Couldn't download the report card. Try again.");
        return;
      }
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 1000);
    }, "image/png");
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setImageState("loading");
          setFeedback("");
          setShowLink(false);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size={iconOnly ? "icon" : "sm"}
          aria-label={iconOnly ? title : undefined}
          title={iconOnly ? title : undefined}
          className={cn("shrink-0 border-primary/50 bg-accent hover:border-primary", iconOnly ? "size-8" : "h-9")}
        >
          <Share2 className="size-4" /> {!iconOnly && "Share"}
        </Button>
      </DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className={`${mode} caniuse-dialog max-h-[calc(100dvh-2rem)] overflow-auto border-0 text-foreground sm:max-w-[680px]`}
      >
        <DialogTitle>{title}</DialogTitle>
        <div className="relative aspect-[1200/630] overflow-hidden rounded-lg bg-background">
          <canvas
            ref={setCanvas}
            width={CARD_WIDTH}
            height={CARD_HEIGHT}
            className={cn(artworkMode, "caniuse-artwork block h-auto w-full")}
            role="img"
            aria-label={post}
          />
          {imageState !== "ready" && (
            <p
              role="status"
              className="absolute inset-0 grid place-items-center bg-background px-4 text-center text-sm text-muted-foreground"
            >
              {imageState === "loading"
                ? "Preparing the report card…"
                : "Couldn't generate the report card. Close Share and try again."}
            </p>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Button size="sm" onClick={copyLink}>
            <Link2 className="size-4" /> Copy link
          </Button>
          <Button asChild variant="outline" size="sm">
            <a href={x.href} target="_blank" rel="noreferrer">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
                <use href="/caniuse-share-icons.svg#x" />
              </svg>
              <span>Post to X</span>
            </a>
          </Button>
          <Button asChild variant="outline" size="sm">
            <a href={linkedin.href} target="_blank" rel="noreferrer">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
                <use href="/caniuse-share-icons.svg#linkedin" />
              </svg>
              <span>Post to LinkedIn</span>
            </a>
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={download}
            disabled={imageState !== "ready"}
          >
            <Download className="size-4" /> Download image
          </Button>
        </div>
        {feedback && (
          <p role="status" className="text-sm text-muted-foreground">
            {feedback}
          </p>
        )}
        {showLink && (
          <Input
            readOnly
            aria-label="Shareable link"
            value={url}
            onFocus={(event) => event.target.select()}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
