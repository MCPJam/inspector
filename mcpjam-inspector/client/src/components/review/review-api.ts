// Every backend function the Review tab calls, and the shapes they return.
// The names live here only, so a rename in the backend is a one-file change.
import { makeFunctionReference } from "convex/server";

export type FixIn = "unknown" | "server" | "client" | "test";

export type QueueReason =
  | { kind: "group"; groupSize: number; groupIndex: number }
  | { kind: "same_case" }
  | { kind: "random" }
  | { kind: "spread" };

export type QueueItem = {
  sessionId: string;
  iterationId: string;
  caseKey: string;
  caseTitle: string;
  environment: string;
  result: "passed" | "failed";
  reason: QueueReason;
  digest: {
    prompt: string;
    toolCalls: string[];
    tokens?: number;
    error?: string;
  };
};

export type NoteAnchor =
  | { kind: "session" }
  | { kind: "turn"; turnId?: string; promptIndex: number }
  | {
      kind: "tool";
      toolCallId?: string;
      toolName: string;
      promptIndex?: number;
    }
  | { kind: "missing"; promptIndex?: number; expected: string };

export type SessionNote = {
  _id: string;
  sessionId: string;
  authorUserId: string;
  kind: "note" | "nothing_to_note" | "suggested";
  anchor: NoteAnchor;
  body: string;
  createdAt: number;
};

export type Finding = {
  decidedAt?: number;
  _id: string;
  status: "proposed" | "accepted" | "dismissed" | "merged";
  source: "pipeline" | "agent" | "member";
  title: string;
  definition: string;
  fixIn?: FixIn;
  noteIds: string[];
  sessionIds: string[];
  caseKeys: string[];
  suggestion?: { id: string };
};

export type Suggestion = {
  id: string;
  title: string;
  rootCause: string | null;
  recommendation: string;
  affected: { sessionId: string; caseKey: string }[];
  decision: Finding | null;
};

export type RunKind = "eval";
export type RunArgs = { runKind: RunKind; runId: string };

export const decisionStatus = makeFunctionReference<
  "mutation",
  { projectId: string; suiteId: string; runId: string; findingId: string; decidedAt?: number },
  { status: "stale" } | { status: "proposed" | "accepted" | "dismissed"; findingId: string }
>("reviewQueue:decisionStatus");

export const getQueue = makeFunctionReference<
  "query",
  { runId: string },
  { total: number; items: QueueItem[] }
>("reviewQueue:getForRun");

// The signed-in member: a session counts as read only from their own notes.
export const getCurrentUser = makeFunctionReference<
  "query",
  Record<string, never>,
  { _id: string } | null
>("users:getCurrentUser");

export const listRunNotes = makeFunctionReference<
  "query",
  RunArgs,
  SessionNote[]
>("sessionNotes:listForRun");

export const addNote = makeFunctionReference<
  "mutation",
  {
    sessionId: string;
    kind?: "note" | "nothing_to_note";
    anchor: NoteAnchor;
    body: string;
  },
  string
>("sessionNotes:add");

export const listRunFindings = makeFunctionReference<
  "query",
  RunArgs,
  { suggestions: Suggestion[]; findings: Finding[] }
>("reviewFindings:listForRun");

export const proposeFindings = makeFunctionReference<
  "mutation",
  RunArgs & {
    findings: { title: string; noteIds?: string[]; sessionIds?: string[] }[];
  },
  string[]
>("reviewFindings:propose");

export const decideFinding = makeFunctionReference<
  "mutation",
  {
    findingId?: string;
    suggestion?: RunArgs & { id: string };
    decision: "accept" | "dismiss";
    fixIn?: FixIn;
  },
  { findingId: string }
>("reviewFindings:decide");

export const undoFinding = makeFunctionReference<
  "mutation",
  { findingId: string },
  { deleted: boolean }
>("reviewFindings:undo");

/** The same action the iteration page reads a trace with. */
export const getTrace = makeFunctionReference<
  "action",
  { iterationId: string; comparison?: Comparison },
  Record<string, unknown> | null
>("testSuites:getTestIterationBlob");

export const FIX_OPTIONS: { id: FixIn; label: string; short: string }[] = [
  { id: "unknown", label: "Not known", short: "not known" },
  { id: "server", label: "The server", short: "the server" },
  { id: "client", label: "The client", short: "the client" },
  { id: "test", label: "The test", short: "the test" },
];

export const fixShort = (fix: FixIn = "unknown") =>
  FIX_OPTIONS.find((o) => o.id === fix)?.short ?? "not known";

export type Comparison = { projectId: string; runId: string; noteId: string };
export type DiscoveryScope = {
  projectId: string;
  runId: string;
  userId: string;
};
export type SimilarSession = Pick<
  QueueItem,
  "sessionId" | "iterationId" | "caseTitle" | "environment" | "result"
> & {
  runId: string;
  runNumber: number;
  reason: string;
  prompt: string;
  toolCalls: string[];
  truncated: boolean;
};
export const similarSessions = makeFunctionReference<
  "query",
  Comparison,
  { current: SimilarSession[]; previous: SimilarSession[]; partial: boolean }
>("reviewQueue:similarSessions");
