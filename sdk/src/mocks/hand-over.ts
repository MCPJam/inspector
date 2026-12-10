/**
 * A climb's hand-over as one prompt: the changes a server's owner, or their
 * coding agent, makes in the server's code so it matches the mock the climb
 * kept. The page's Copy fix prompt and the CLI give the same text. Browser-safe.
 */
import type { JsonValue } from "./definition-types.js";
import type { ServerChange } from "./server-changes.js";

export interface HandOverRound {
  number: number;
  summary: string;
  /** Kept by a member's choice rather than by the rule. */
  byMember?: boolean;
}

/** The client and models a climb's baseline run recorded; every round runs with them. */
export interface HandOverRanWith {
  clientName?: string;
  models?: string[];
}

export interface HandOverInput {
  /** The real server's name, as the project lists it. */
  serverName: string;
  /** Worded here from the recorded ids, so the page and the CLI give the same text. */
  ranWith?: HandOverRanWith;
  /** The kept rounds the best mock carries, in order. */
  keptRounds: HandOverRound[];
  /** Rounds the best mock was built on that a member reverted since; their change is in the list. */
  revertedInside?: HandOverRound[];
  changes: ServerChange[];
  /** The suite to rerun on the built server, and the run to compare with. */
  suiteId?: string;
  bestRunId?: string;
  /** The real server's values were not readable, so each change gives only the value to set. */
  realValuesUnread?: boolean;
}

/** The fields of a climb round the hand-over reads. */
export interface HandOverRoundRecord {
  number: number;
  kind: "baseline" | "change";
  runId: string;
  againstRunId: string;
  status: string;
  verdict?: string;
  decidedBy?: "rule" | "member";
  summary: string;
  mockServerId: string;
  mockVersion: number;
}

export interface HandOverRounds<R extends HandOverRoundRecord> {
  /** The settled round whose run is the best so far; a change round only when one was kept. */
  best?: R;
  /** Round 0, the unchanged mock the changes are measured from. */
  base?: R;
  /** The kept change rounds the best mock was built on, oldest first, ending with the best. */
  kept: R[];
  /** Rounds the best mock was built on that a member reverted since: the best mock still carries their change. */
  revertedInside: R[];
  /** Kept rounds the best mock does not carry, such as one a member kept after later rounds ran without it. */
  keptElsewhere: R[];
}

/**
 * Which rounds a hand-over covers. Each round is compared with the best run
 * of its time, so following each round's `againstRunId` back from the best
 * gives the rounds its mock was built on. Nothing is covered unless the best
 * is a kept change round. A round on that line a member reverted since is
 * listed apart, as its change is still in the best mock, and so is a round
 * kept off that line, whose change is not.
 */
export function handOverRounds<R extends HandOverRoundRecord>(
  rounds: readonly R[],
  bestRunId: string
): HandOverRounds<R> {
  const byRun = new Map(rounds.map((r) => [r.runId, r]));
  const best = rounds.find(
    (r) => r.runId === bestRunId && r.status === "settled"
  );
  const base = [...rounds]
    .reverse()
    .find((r) => r.kind === "baseline" && r.status === "settled");
  const line: R[] = [];
  const seen = new Set<string>();
  const start =
    best?.kind === "change" && best.verdict === "kept" ? best : undefined;
  for (
    let r = start;
    r && r.kind === "change" && !seen.has(r.runId);
    r = byRun.get(r.againstRunId)
  ) {
    seen.add(r.runId);
    line.unshift(r);
  }
  return {
    ...(best ? { best } : {}),
    ...(base ? { base } : {}),
    kept: line.filter((r) => r.verdict === "kept"),
    revertedInside: line.filter((r) => r.verdict !== "kept"),
    keptElsewhere: rounds.filter(
      (r) => r.kind === "change" && r.verdict === "kept" && !seen.has(r.runId)
    ),
  };
}

/** "a", "a and b", "a, b and c". */
const listOf = (items: string[]) =>
  items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** "anthropic/claude-sonnet-4.5 on Claude Code", as far as the baseline run recorded it. */
function measuredWith(ranWith?: HandOverRanWith): string | undefined {
  const client = ranWith?.clientName?.trim();
  const models = listOf([
    ...new Set((ranWith?.models ?? []).map((m) => m.trim()).filter(Boolean)),
  ]);
  if (client && models) return `${models} on ${client}`;
  return client || models || undefined;
}

function block(value: JsonValue): string {
  const text =
    typeof value === "string" ? value : JSON.stringify(value, null, 2);
  const fence = text.includes("```") ? "~~~~" : "```";
  return `${fence}\n${text}\n${fence}`;
}

const indent = (text: string) =>
  text
    .split("\n")
    .map((line) => (line ? `   ${line}` : line))
    .join("\n");

/** The steps, one numbered entry per change, each with its values. */
function steps(changes: ServerChange[]): string[] {
  return changes.map((change, i) => {
    const lines = [
      `${i + 1}. ${change.standIn ? "(stand-in) " : ""}${change.instruction}`,
    ];
    if (change.now !== undefined)
      lines.push(indent(`Now:\n${block(change.now)}`));
    if (change.to !== undefined) {
      lines.push(
        indent(
          `${change.now !== undefined ? "Change to" : "As the mock had it"}:\n${block(change.to)}`
        )
      );
    }
    return lines.join("\n");
  });
}

/**
 * The prompt, or an empty string when nothing was kept. It says what was
 * measured and how, lists each change with the real value and the new one,
 * and asks for the suite to be rerun on the built server, since a keep on a
 * mock is not yet an improvement.
 */
export function handOverPrompt(input: HandOverInput): string {
  const { serverName, keptRounds, changes } = input;
  if (changes.length === 0) return "";
  const ranWith = measuredWith(input.ranWith);
  const kept = keptRounds.map((r) => `round ${r.number} (${r.summary})`);
  const byMember = keptRounds
    .filter((r) => r.byMember)
    .map((r) => `round ${r.number}`);
  const intro = [
    `Change the MCP server "${serverName}" in its source code to match the changes below.`,
    "",
    `MCPJam tried changes to this server on a mock, one change a round, and kept these because its eval suite did better with them${ranWith ? `, run with ${ranWith}` : ""}.${kept.length > 0 ? ` Kept: ${listOf(kept)}.` : ""}`,
  ];
  if (byMember.length > 0) {
    intro.push(
      `A member kept ${listOf(byMember)} by their own choice, not because the change beat the noise between runs.`
    );
  }
  const reverted = (input.revertedInside ?? []).map(
    (r) => `round ${r.number} (${r.summary})`
  );
  if (reverted.length > 0) {
    intro.push(
      `The list also carries ${listOf(reverted)}, which a member reverted after later rounds were built on it. Check with the server's owner before making that change.`
    );
  }
  intro.push(
    "",
    "Make each change in the code that defines the server's tools, prompts and resources. Leave everything else as it is."
  );
  const notes: string[] = [];
  if (changes.some((c) => c.standIn)) {
    notes.push(
      "Changes marked (stand-in) were answered by the mock itself, so no code does them yet. Write code that returns what the mock returned for those inputs and answers other inputs the same way."
    );
  }
  if (input.realValuesUnread) {
    notes.push(
      "The real server's values were not readable with the mock, so each change gives only the value the mock had."
    );
  }
  const rerun = input.suiteId
    ? ` Once the built server is the one the project points at, run \`mcpjam cloud eval run --suite ${input.suiteId}\`${input.bestRunId ? ` and compare it with the climb's best run, ${input.bestRunId}` : ""}.`
    : "";
  notes.push(
    `A change kept on a mock held for one client and model, on the suite's own cases, in one run. It is an improvement once the gain holds on the built server.${rerun}`
  );
  return [
    ...intro,
    "",
    steps(changes).join("\n\n"),
    "",
    notes.join("\n\n"),
  ].join("\n");
}
