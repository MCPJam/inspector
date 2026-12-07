import { Fragment, useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import {
  CHATGPT_PLUGIN_FLOW,
  CLAUDE_CONNECTOR_FLOW,
  type DirectoryFlow,
} from "@mcpjam/sdk/browser";
import { Button } from "@mcpjam/design-system/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { ConformanceServerPicker } from "@/components/conformance/ConformancePageChrome";
import { DirectoryChecks } from "./DirectoryChecks";
import { ReadinessCheckStatus } from "./ReadinessCheckStatus";
import type { SavedServer } from "./ReadinessPage";
import { useCheckSubmission } from "./use-readiness-check-records";

const DIRECTORIES = [
  { name: "Claude", flow: CLAUDE_CONNECTOR_FLOW },
  { name: "ChatGPT", flow: CHATGPT_PLUGIN_FLOW },
] as const;
function ServerChecks({
  projectId,
  server,
  directory,
}: {
  projectId: string;
  server: SavedServer;
  directory: DirectoryFlow["directory"];
}) {
  const [attempt, setAttempt] = useState(0);
  const claude = useCheckSubmission(
    projectId,
    server.id,
    CLAUDE_CONNECTOR_FLOW.id,
    attempt,
  );
  const chatgpt = useCheckSubmission(
    projectId,
    server.id,
    CHATGPT_PLUGIN_FLOW.id,
    attempt,
  );
  const records = [claude, chatgpt];
  const index = directory === "claude" ? 0 : 1;
  const record = records[index];
  const flow = DIRECTORIES[index].flow;
  return (
    <>
      <DirectoryChecks
        key={directory}
        projectId={projectId}
        server={server}
        flow={flow}
        submissionId={record.id}
        recordState={record.state}
        ensureSubmission={record.ensure}
        onRetry={() => setAttempt(attempt + 1)}
      />
      <section className="rounded-lg border border-border px-4 py-3 sm:px-5">
        <h2 className="text-base font-semibold">Submission status</h2>
        <p className="text-sm text-muted-foreground">
          Record what each directory tells you.
        </p>
        <div className="mt-2 divide-y divide-border">
          {DIRECTORIES.map(({ name }, i) => {
            const entry = records[i];
            return entry.state === "ready" ? (
              <ReadinessCheckStatus
                key={name}
                directory={name}
                projectId={projectId}
                submissionId={entry.id}
                ensureSubmission={entry.ensure}
              />
            ) : (
              <div
                key={name}
                className="flex items-center justify-between gap-2 py-2 text-sm"
              >
                <span>{name}</span>
                {entry.state === "error" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setAttempt(attempt + 1)}
                  >
                    Retry loading status
                  </Button>
                ) : (
                  <span className="text-muted-foreground">Loading status…</span>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}

export function ReadinessChecks({
  projectId,
  servers,
  selected,
  loading,
  onSelect,
  onSubmissions,
}: {
  projectId: string | null;
  servers: readonly SavedServer[];
  selected: string | null;
  loading: boolean;
  onSelect: (name: string) => void;
  onSubmissions: () => void;
}) {
  const [directory, setDirectory] =
    useState<DirectoryFlow["directory"]>("claude");
  const server = servers.find(({ server }) => server.name === selected);
  const serverLabel = useId();
  return (
    <div className="h-full min-h-0 overflow-y-auto bg-background text-foreground">
      <main className="mx-auto max-w-5xl space-y-5 px-4 py-5 sm:px-6 sm:py-7">
        <header className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-2xl font-semibold">Marketplace readiness</h1>
            <Button variant="ghost" size="sm" onClick={onSubmissions}>
              Saved submissions
            </Button>
          </div>
          <ol
            aria-label="Submission phases"
            className="flex flex-wrap items-center gap-2 text-sm"
          >
            {["Check", "Prepare", "Submit", "Track"].map((phase, index) => (
              <Fragment key={phase}>
                {index > 0 && (
                  <li aria-hidden="true">
                    <ChevronRight className="size-3 text-muted-foreground" />
                  </li>
                )}
                <li
                  aria-current={index === 0 ? "step" : undefined}
                  className={
                    index === 0
                      ? "rounded-md bg-accent px-2 py-1 font-medium text-accent-foreground"
                      : "text-muted-foreground"
                  }
                >
                  {phase}
                  {index > 0 && <span className="sr-only">, unavailable</span>}
                </li>
              </Fragment>
            ))}
          </ol>
        </header>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex items-center gap-2">
            <span id={serverLabel} className="text-sm font-medium">
              Server
            </span>
            <ConformanceServerPicker
              servers={servers.map((entry) => entry.server)}
              loading={loading}
              selectedName={server?.server.name ?? null}
              onSelect={onSelect}
              labelledBy={serverLabel}
            />
          </div>
          <div className="flex items-center gap-2">
            <span
              className="text-sm font-medium"
              id={`${serverLabel}-directory`}
            >
              Directory
            </span>
            <Select
              value={directory}
              onValueChange={(value) =>
                setDirectory(value === "openai" ? "openai" : "claude")
              }
            >
              <SelectTrigger
                aria-labelledby={`${serverLabel}-directory`}
                size="sm"
                className="w-32"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DIRECTORIES.map(({ name, flow }) => (
                  <SelectItem key={flow.directory} value={flow.directory}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        {projectId && server ? (
          <ServerChecks
            key={`${projectId}:${server.id}`}
            projectId={projectId}
            server={server}
            directory={directory}
          />
        ) : (
          <p className="rounded-lg border border-border p-5 text-sm text-muted-foreground">
            {loading
              ? "Loading saved servers…"
              : "Choose a saved server to run marketplace checks."}
          </p>
        )}
      </main>
    </div>
  );
}
