import type { ReactNode } from "react";
import { FileText, LoaderCircle, Search } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { ErrorCard } from "@/components/ui/error-card";

function ClientExample({ claude }: { claude?: boolean }) {
  const name = claude ? "Claude" : "ChatGPT";
  return (
    <article
      aria-label={`${name} example`}
      className={`w-full rounded-xl border bg-card text-card-foreground lg:w-11/12 ${claude ? "lg:-rotate-2" : "lg:ml-auto lg:rotate-2"}`}
    >
      <header className="flex items-center gap-2 border-b px-4 py-2.5 text-sm font-medium">
        <img
          src={claude ? "/claude_logo.png" : "/openai_logo.png"}
          alt=""
          className="size-4"
        />
        {name}
      </header>
      <div className="space-y-3 p-4 text-sm">
        <p className="ml-auto w-fit rounded-lg bg-muted px-3 py-1.5">
          How do I undo the last deploy?
        </p>
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Search aria-hidden="true" className="size-3.5" />
          {claude ? "Used Docs connector" : "Searched deployment docs"}
        </p>
        {claude ? (
          <p className="font-serif text-base">
            Open <strong>Deployments → Production</strong>, select the last
            healthy release, and choose <strong>Roll back</strong>.
          </p>
        ) : (
          <div>
            <p className="font-medium">Roll back to the last healthy release</p>
            <ol className="ml-5 list-decimal">
              <li>Open Deployments → Production.</li>
              <li>Select the last healthy release and choose Roll back.</li>
            </ol>
          </div>
        )}
        <p className="flex w-fit items-center gap-1.5 rounded-md border px-2 py-1 text-xs text-muted-foreground">
          <FileText aria-hidden="true" className="size-3.5" />
          Deployment rollback guide
        </p>
      </div>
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
    <section className="grid min-h-full items-center gap-8 px-5 py-10 sm:px-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:gap-16 lg:px-12">
      <div className="w-full max-w-md space-y-5">
        <h1 className="max-w-[18ch] text-pretty text-4xl font-semibold tracking-tight xl:text-5xl">
          Bring your server to Claude and ChatGPT
        </h1>
        <p className="max-w-[42ch] text-muted-foreground">
          You’ve built the server. See what’s ready and what to fix before you
          submit.
        </p>
        <div className="space-y-3">
          {selection}
          {children}
        </div>
      </div>
      <figure className="mx-auto grid w-full max-w-xl gap-3 lg:gap-1">
        <ClientExample claude />
        <ClientExample />
        <figcaption className="pt-2 text-xs text-muted-foreground">
          Simulated conversations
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
          <div className="flex items-start gap-3" role="status">
            <LoaderCircle
              aria-hidden="true"
              className="mt-0.5 size-4 text-muted-foreground motion-safe:animate-spin"
            />
            <div>
              <p className="text-sm font-medium">
                Running {directoryName} checks
              </p>
              <p className="text-sm text-muted-foreground">
                Checking the connection, tools, and available submission
                details.
              </p>
            </div>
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
