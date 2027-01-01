import { useId } from "react";
import { Card } from "@mcpjam/design-system/card";
import { CopyableCodeBlock } from "@/components/evals/copyable-code-block";

const SKILL_URL =
  "https://github.com/MCPJam/inspector/tree/main/skills/climb-an-mcp-server";

/** A value as one word for a POSIX shell: plain names and IDs stay bare. */
export function shellWord(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value)
    ? value
    : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * What a person can act on while a climb has no rounds. A coding agent runs
 * the rounds through MCPJam's MCP server or CLI (Ask MCPJam has no climb or
 * mock tools), so this gives a prompt for one, and the CLI commands for the
 * first round with this climb filled in.
 */
export function ClimbStart({
  climbId,
  projectId,
  serverId,
  serverName,
  preview,
  objective,
}: {
  preview?: boolean;
  objective?: "pass_rate" | "tokens";
  climbId: string;
  projectId: string;
  serverId: string;
  serverName?: string;
}) {
  const headingId = useId();
  // A mock of its own: a second climb on a mock an earlier one changed took
  // that change as its baseline.
  const mock = shellWord(`${serverName ?? "Server"} (climb ${climbId.slice(-6)})`);
  const project = shellWord(projectId);
  const aim = objective
    ? ` Leave the baseline without an aim. For each change, use --aim ${objective} to ${objective === "tokens" ? "reduce tokens per task" : "raise the pass rate"}. Check for regressions and report uncertain results separately.`
    : "";
  const prompt = `Run climb ${climbId} in project ${projectId} with the climb-an-mcp-server skill: make a new mock of ${serverName ?? "its server"} for this climb, run the baseline round, then one change a round.${aim}`;
  const makeMock = `mcpjam cloud mocks create --project ${project} --name ${mock} --server ${shellWord(serverId)} --definition '{}'`;
  const checkForwarding = `mcpjam cloud mocks policy get --project ${project} --mock ${mock}`;
  // Each climb has one baseline. Keep its key stable if the user copies the command again.
  const requestKey = shellWord(`baseline-${climbId}`);
  const runBaseline = `mcpjam cloud climbs round --project ${project} --climb ${shellWord(climbId)} --mock ${mock} --summary 'No change, to measure noise' --baseline --request-key ${requestKey}`;

  return (
    <Card className="gap-3 px-5 py-4 shadow-none" role="region" aria-labelledby={headingId}>
      <h2 id={headingId} className="text-lg font-semibold tracking-tight">
        Start the climb
      </h2>
      <p className="text-sm text-muted-foreground">
        A coding agent runs the rounds through MCPJam's MCP server or CLI. Give
        it this prompt and the{" "}
        <a
          href={SKILL_URL}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2"
        >
          climb-an-mcp-server skill
        </a>
        . It makes a new mock of {serverName ?? "the server"} for this climb,
        runs the {preview ? "Benchmark" : "suite"} once on the unchanged mock as the baseline round, then
        tries one change a round.
      </p>
      <CopyableCodeBlock
        code={prompt}
        copyLabel="Copy the prompt"
        preClassName="whitespace-pre-wrap"
      />
      <p className="text-sm text-muted-foreground">
        Or start it from your terminal with the MCPJam CLI. The first command
        makes this climb's mock. The second checks that its forwarding is
        allow: under block the mock can't call the real server, so the baseline
        would measure the block, and only a workspace admin can change it. The
        third runs the {preview ? "Benchmark" : "suite"} once on the mock, which uses credits like any eval
        run.
      </p>
      <CopyableCodeBlock
        code={makeMock}
        copyLabel="Copy the command that makes the mock"
        preClassName="whitespace-pre-wrap break-words"
      />
      <CopyableCodeBlock
        code={checkForwarding}
        copyLabel="Copy the command that checks the mock's forwarding"
        preClassName="whitespace-pre-wrap break-words"
      />
      <CopyableCodeBlock
        code={runBaseline}
        copyLabel="Copy the command that runs the baseline round"
        preClassName="whitespace-pre-wrap break-words"
      />
      <p className="text-xs text-muted-foreground">
        The baseline round shows here once its run starts. Change rounds start
        after it settles.
      </p>
    </Card>
  );
}
