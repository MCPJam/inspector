import { useState, type ReactNode } from "react";
import { CHATGPT_PLUGIN_FLOW, CLAUDE_CONNECTOR_FLOW, type DirectoryFlow } from "@mcpjam/sdk/browser";
import { Button } from "@mcpjam/design-system/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { DirectoryChecks } from "./DirectoryChecks";
import { ReadinessCheckStart } from "./ReadinessCheckStart";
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
  const { flow, name } = DIRECTORIES[directory === "claude" ? 0 : 1];
  const record = useCheckSubmission(projectId, server.id, flow.id, attempt);
  return (
    <DirectoryChecks
      key={directory}
      projectId={projectId}
      server={server}
      flow={flow}
      directoryName={name}
      selection={selection}
      onSubmissions={onSubmissions}
      submissionId={record.id}
      recordState={record.state}
      ensureSubmission={record.ensure}
      onRetry={() => setAttempt(attempt + 1)}
    />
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
  const [directory, setDirectory] = useState<DirectoryFlow["directory"]>("claude");
  const directoryChoice = DIRECTORIES[directory === "claude" ? 0 : 1];
  const server = servers.find(({ server }) => server.name === selected);
  const selection = (
    <div className="grid gap-3 @[25rem]:grid-cols-2">
      <div className="min-w-0 space-y-1.5">
        <label id="readiness-server-label" className="text-sm font-medium">
          Saved server
        </label>
        <Select
          value={server?.server.name ?? ""}
          onValueChange={onSelect}
          disabled={loading || !servers.length}
        >
          <SelectTrigger aria-labelledby="readiness-server-label" className="w-full">
            <SelectValue placeholder={loading ? "Loading servers…" : "Select a server"} />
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
          onValueChange={(value) => setDirectory(value === "openai" ? "openai" : "claude")}
        >
          <SelectTrigger aria-labelledby="readiness-directory-label" className="w-full">
            <SelectValue>
              <DirectoryLabel {...directoryChoice} />
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {DIRECTORIES.map((choice) => (
              <SelectItem key={choice.flow.directory} value={choice.flow.directory}>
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
      <main className="@container mx-auto h-full max-w-7xl">
        {projectId && server ? (
          <ServerChecks
            key={`${projectId}:${server.id}:${directory}`}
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
            </div>
          </ReadinessCheckStart>
        )}
      </main>
    </div>
  );
}
