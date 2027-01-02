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
import { DirectoryChecks } from "./DirectoryChecks";
import { ReadinessCheckStart } from "./ReadinessCheckStart";
import { useReadinessCheckStatus } from "./ReadinessCheckStatus";
import type { SavedServer } from "./ReadinessPage";
import { useCheckSubmission } from "./use-readiness-check-records";

const DIRECTORIES = [
  { name: "Claude", logo: "/claude_logo.png", flow: CLAUDE_CONNECTOR_FLOW },
  { name: "ChatGPT", logo: "/openai_logo.png", flow: CHATGPT_PLUGIN_FLOW },
] as const;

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
  selection,
  onSubmissions,
}: {
  projectId: string;
  server: SavedServer;
  directory: DirectoryFlow["directory"];
  selection: ReactNode;
  onSubmissions: () => void;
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
        selection={selection}
        onSubmissions={onSubmissions}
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
  const selection = (
    <div className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-3">
      <div className="min-w-0 space-y-1.5">
        <label id="readiness-server-label" className="text-sm font-medium">
          Saved server
        </label>
        <Select
          value={server?.server.name ?? ""}
          onValueChange={onSelect}
          disabled={loading || !servers.length}
        >
          <SelectTrigger
            aria-labelledby="readiness-server-label"
            className="w-full"
          >
            <SelectValue
              placeholder={loading ? "Loading servers…" : "Select a server"}
            />
          </SelectTrigger>
          <SelectContent>
            {servers.map(({ server }) => (
              <SelectItem key={server.name} value={server.name}>
                {server.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="min-w-0 space-y-1.5">
        <label id="readiness-directory-label" className="text-sm font-medium">
          Directory
        </label>
        <Select
          value={directory}
          onValueChange={(value) =>
            setDirectory(value === "openai" ? "openai" : "claude")
          }
        >
          <SelectTrigger
            aria-labelledby="readiness-directory-label"
            className="w-full"
          >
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
      </div>
    </div>
  );

  return (
    <div className="h-full min-h-0 overflow-y-auto bg-background text-foreground">
      <main className="mx-auto h-full max-w-7xl">
        {projectId && server ? (
          <ServerChecks
            key={`${projectId}:${server.id}`}
            projectId={projectId}
            server={server}
            directory={directory}
            selection={selection}
            onSubmissions={onSubmissions}
          />
        ) : (
          <ReadinessCheckStart selection={selection}>
            {!loading && (
              <p className="text-sm text-muted-foreground">
                {servers.length
                  ? "Choose a saved server to run checks."
                  : "Save a server in Connect to run checks."}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button disabled>Run checks</Button>
              <Button variant="ghost" onClick={onSubmissions}>
                Saved submissions
              </Button>
            </div>
          </ReadinessCheckStart>
        )}
      </main>
    </div>
  );
}
