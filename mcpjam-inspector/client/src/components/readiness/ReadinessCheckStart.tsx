import type { ReactNode } from "react";
import { Check, LoaderCircle } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { ErrorCard } from "@/components/ui/error-card";

function ClientExample({ claude }: { claude?: boolean }) {
  const name = claude ? "Claude" : "ChatGPT";
  return (
    <article
      aria-label={`${name} example`}
      className={`relative w-full rounded-2xl border bg-background p-4 text-sm shadow-[0_6px_0_var(--muted)] md:w-[87%] ${claude ? "-rotate-3" : "ml-auto rotate-3"}`}
    >
      <header className="flex items-center justify-between border-b pb-3 font-semibold">
        <span className="grid size-7 place-items-center rounded-lg border bg-muted">
          <img src={claude ? "/claude_logo.png" : "/openai_logo.png"} alt="" className="size-4" />
        </span>
        {name}
      </header>
      <p className="my-4 ml-auto w-fit rounded-lg bg-muted px-3 py-2">
        {claude ? "Where is the incident response playbook?" : "Who owns the on-call handoff?"}
      </p>
      <p className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Check aria-hidden className="size-3.5" />
        {claude ? "Searched Acme Docs" : "Used Acme Docs"}
      </p>
      {claude ? (
        <p>
          Start with <strong>Incident response → Triage</strong>. It lists the on-call roles and the
          first steps for a new incident.
        </p>
      ) : (
        <p>
          <strong>The outgoing incident lead.</strong> They update the incident channel and confirm who
          is taking over.
        </p>
      )}
    </article>
  );
}

export function ReadinessCheckStart({
  selection,
  children,
}: {
  selection: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="grid min-h-full items-center gap-9 px-5 py-12 sm:px-10 @[50rem]:grid-cols-2 @[60rem]:gap-16 lg:px-12">
      <div className="min-w-0 space-y-5">
        <h1 className="max-w-[13ch] text-[clamp(2.35rem,5.2cqw,3.875rem)] font-bold leading-[1.02] tracking-[-0.06em]">
          Bring your MCP server to Claude and ChatGPT
        </h1>
        <p className="max-w-[42ch] text-muted-foreground">
          Check what your server needs before you submit it to a directory.
        </p>
        <div className="space-y-3">
          {selection}
          {children}
        </div>
      </div>
      <figure className="isolate mx-auto w-full max-w-xl px-3 py-5">
        <ClientExample claude />
        <ClientExample />
        <figcaption className="pt-6 text-center text-xs text-muted-foreground">
          Example conversations using the same MCP server
        </figcaption>
      </figure>
    </section>
  );
}

export function ReadinessRunNotice({
  directoryName,
  running,
  failure,
  unavailable,
  cancelled,
  onCancel,
}: {
  directoryName: string;
  running: boolean;
  failure?: string | null;
  unavailable: boolean;
  cancelled: boolean;
  onCancel?: () => void;
}) {
  return (
    <>
      {running && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4">
          <div className="flex items-center gap-3" role="status">
            <LoaderCircle
              aria-hidden="true"
              className="size-4 text-muted-foreground motion-safe:animate-spin"
            />
            <p className="text-sm font-medium">Running {directoryName} checks</p>
          </div>
          {onCancel && (
            <Button size="sm" variant="outline" onClick={onCancel}>
              Cancel run
            </Button>
          )}
        </section>
      )}
      {!running && failure && <ErrorCard error={failure} />}
      {unavailable && (
        <p className="text-sm text-muted-foreground">Choose a saved remote server to run checks.</p>
      )}
      {cancelled && !running && (
        <p role="status" className="text-sm text-muted-foreground">
          Run cancelled. Run checks again when ready.
        </p>
      )}
    </>
  );
}
