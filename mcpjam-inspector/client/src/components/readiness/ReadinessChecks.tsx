import { useState, type ReactNode } from "react";
import {
  CHATGPT_PLUGIN_FLOW,
  CLAUDE_CONNECTOR_FLOW,
  type DirectoryFlow,
} from "@mcpjam/sdk/browser";
import { Button } from "@mcpjam/design-system/button";
import { Badge } from "@mcpjam/design-system/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { ConformanceServerPicker } from "@/components/conformance/ConformancePageChrome";
import { DirectoryChecks } from "./DirectoryChecks";
import { useReadinessCheckStatus } from "./ReadinessCheckStatus";
import type { SavedServer } from "./ReadinessPage";
import { useCheckSubmission } from "./use-readiness-check-records";

const DIRECTORIES = [
  { name: "Claude", logo: "/claude_logo.png", flow: CLAUDE_CONNECTOR_FLOW },
  { name: "ChatGPT", logo: "/openai_logo.png", flow: CHATGPT_PLUGIN_FLOW },
] as const;
const UPCOMING_PHASES = ["Prepare", "Submit", "Track"];

function DirectoryLabel({ name, logo }: { name: string; logo: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <img src={logo} alt="" className="size-4 rounded-sm object-contain" />
      {name}
    </span>
  );
}

function ServerChecks({
  projectId,
  server,
  directory,
  renderHeader,
}: {
  projectId: string;
  server: SavedServer;
  directory: DirectoryFlow["directory"];
  renderHeader: (action?: ReactNode) => ReactNode;
}) {
  const [attempt, setAttempt] = useState(0);
  const claude = useCheckSubmission(projectId, server.id, CLAUDE_CONNECTOR_FLOW.id, attempt);
  const chatgpt = useCheckSubmission(projectId, server.id, CHATGPT_PLUGIN_FLOW.id, attempt);
  const records = [claude, chatgpt];
  const claudeStatus = useReadinessCheckStatus({
    directory: "Claude",
    projectId,
    submissionId: claude.id,
    ensureSubmission: claude.ensure,
  });
  const chatgptStatus = useReadinessCheckStatus({
    directory: "ChatGPT",
    projectId,
    submissionId: chatgpt.id,
    ensureSubmission: chatgpt.ensure,
  });
  const statuses = [claudeStatus, chatgptStatus];
  const index = directory === "claude" ? 0 : 1;
  const record = records[index];
  const { flow, name } = DIRECTORIES[index];
  const renderStatus = (i: number) => {
    const directory = DIRECTORIES[i];
    const entry = records[i];
    const status = statuses[i];
    const action =
      entry.state === "error" ? "Retry loading status" : status.action;
    return (
      <Button
        key={directory.name}
        size="sm"
        variant="ghost"
        disabled={entry.state === "loading" || status.state === "loading"}
        aria-label={`${action} for ${directory.name}`}
        aria-description={entry.state === "ready" ? status.label : undefined}
        onClick={
          entry.state === "error"
            ? () => setAttempt(attempt + 1)
            : status.onAction
        }
      >
        <DirectoryLabel {...directory} />
        <Badge variant="outline" className="font-normal text-muted-foreground">
          {entry.state === "loading"
            ? "Loading…"
            : entry.state === "error"
              ? "Unavailable"
              : status.label}
        </Badge>
      </Button>
    );
  };
  return (
    <>
      <DirectoryChecks
        key={directory}
        projectId={projectId}
        server={server}
        flow={flow}
        directoryName={name}
        renderHeader={renderHeader}
        statusStrip={
          <section aria-label="Submission status" className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border py-2">
            <h2 className="text-xs font-medium">Submission status</h2>
            {DIRECTORIES.map((_, i) => renderStatus(i))}
          </section>
        }
        progressStatus={
          <section className="space-y-1 rounded-lg border border-border p-4">
            <h2 className="text-sm font-medium">{name} submission status</h2>
            {renderStatus(index)}
          </section>
        }
        submissionId={record.id}
        recordState={record.state}
        ensureSubmission={record.ensure}
        onRetry={() => setAttempt(attempt + 1)}
      />
      {claudeStatus.dialog}
      {chatgptStatus.dialog}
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
  const directoryChoice = DIRECTORIES[directory === "claude" ? 0 : 1];
  const server = servers.find(({ server }) => server.name === selected);
  const renderHeader = (runAction?: ReactNode) => (
    <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3 border-b border-border">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          Marketplace readiness
        </h1>
        <p className="text-sm">
          Check a saved server against Claude or ChatGPT before you submit.
        </p>
        <ConformanceServerPicker
          servers={servers.map((entry) => entry.server)}
          loading={loading}
          selectedName={server?.server.name ?? null}
          onSelect={onSelect}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onSubmissions}>
          Saved submissions
        </Button>
        <Select
          value={directory}
          onValueChange={(value) =>
            setDirectory(value === "openai" ? "openai" : "claude")
          }
        >
          <SelectTrigger aria-label="Directory" size="sm" className="w-40">
            <SelectValue>
              <DirectoryLabel {...directoryChoice} />
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {DIRECTORIES.map((choice) => (
              <SelectItem
                key={choice.flow.directory}
                value={choice.flow.directory}
              >
                <DirectoryLabel {...choice} />
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {runAction}
      </div>
      <ol
        aria-label="Submission phases"
        className="flex w-full list-decimal flex-wrap items-center gap-x-9 gap-y-2 border-t border-border py-3 pl-5 text-xs"
      >
        <li aria-current="step" className="font-semibold">
          <Badge variant="secondary">Check</Badge>
        </li>
        {UPCOMING_PHASES.map((phase) => (
          <li key={phase}>{phase} (upcoming)</li>
        ))}
      </ol>
    </header>
  );

  return (
    <div className="h-full min-h-0 overflow-y-auto bg-background text-foreground">
      <main className="mx-auto max-w-7xl px-4 py-5 sm:px-8 sm:py-7">
        {projectId && server ? (
          <ServerChecks
            key={`${projectId}:${server.id}`}
            projectId={projectId}
            server={server}
            directory={directory}
            renderHeader={renderHeader}
          />
        ) : (
          <>
            {renderHeader()}
            <p className="py-5 text-sm text-muted-foreground">
              {loading
                ? "Loading saved servers…"
                : "Choose a saved server to run marketplace checks."}
            </p>
          </>
        )}
      </main>
    </div>
  );
}
