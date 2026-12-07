import type { ReactNode } from "react";
import { Globe } from "lucide-react";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import type { SavedServer } from "./ReadinessPage";

export function ReadinessRunNotice({
  directoryName,
  running,
  failure,
  recordError,
  unavailable,
  cancelled,
  onCancel,
}: {
  directoryName: string;
  running: boolean;
  failure?: string | null;
  recordError: boolean;
  unavailable: boolean;
  cancelled: boolean;
  onCancel?: () => void;
}) {
  return (
    <>
      {running && (
        <section
          className="space-y-3 rounded-lg border border-border p-5"
          aria-label="Check progress"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="font-semibold" role="status">
              Running {directoryName} checks
            </p>
            {onCancel && (
              <Button size="sm" variant="outline" onClick={onCancel}>
                Cancel run
              </Button>
            )}
          </div>
          <div
            role="progressbar"
            aria-label={`Running ${directoryName} checks`}
            className="h-2 rounded-full bg-primary/25 motion-safe:animate-pulse"
          />
        </section>
      )}
      {!running && failure && (
        <p role="alert" className="text-sm text-destructive">
          {failure} Choose Retry checks to try again.
        </p>
      )}
      {recordError && (
        <p role="alert" className="text-sm text-destructive">
          Could not load saved checks.
        </p>
      )}
      {unavailable && (
        <p className="text-sm text-muted-foreground">
          Choose a saved remote server to run checks.
        </p>
      )}
      {cancelled && !running && (
        <p role="status" className="text-sm text-muted-foreground">
          Run cancelled. Run checks again when ready.
        </p>
      )}
    </>
  );
}

export function ReadinessCheckStart({
  directoryName,
  server,
  running,
  loading,
  runNotice,
  runAction,
  packageControls,
}: {
  directoryName: string;
  server: SavedServer["server"];
  running: boolean;
  loading: boolean;
  runNotice: ReactNode;
  runAction: ReactNode;
  packageControls: ReactNode;
}) {
  const config = server.config;
  const address = config && "url" in config ? String(config.url) : "";
  const endpoint = URL.canParse(address) ? new URL(address) : undefined;
  const location = endpoint ? endpoint.host + endpoint.pathname : undefined;
  if (running) return runNotice;
  return (
    <div className="space-y-4 md:max-w-2xl">
      <section
        className="space-y-3 rounded-xl border border-border p-5 sm:p-6"
        aria-label="Run readiness checks"
      >
        <Badge variant="secondary">
          {loading ? "Loading saved checks…" : "No checks run"}
        </Badge>
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">
            Check readiness for {directoryName}
          </h2>
          <p className="text-sm text-muted-foreground">
            See blockers and find out what you still need to verify.
          </p>
        </div>
        {runNotice}
        {packageControls}
        {runAction}
      </section>
      <section className="flex items-center gap-3 rounded-lg border border-border px-4 py-3">
        <Globe
          className="size-5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{server.name}</p>
          {location && (
            <p
              title={location}
              className="truncate font-code text-xs text-muted-foreground"
            >
              {location}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
