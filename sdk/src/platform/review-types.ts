/**
 * The shapes of session review: the queue of sessions to read, the notes a
 * reviewer writes on a session, and the findings drawn from them. A finding is
 * accepted or dismissed by a member in the app; no operation does either.
 */

/** Where in a session a note points. */
export type PlatformReviewAnchor =
  | { kind: "session" }
  | { kind: "turn"; turnId?: string; promptIndex: number }
  | {
      kind: "tool";
      toolCallId?: string;
      toolName: string;
      promptIndex?: number;
    }
  | { kind: "missing"; promptIndex?: number; expected: string };

export type PlatformReviewReason =
  | { kind: "group"; groupSize: number; groupIndex: number }
  | { kind: "same_case" }
  | { kind: "random" }
  | { kind: "spread" };

export interface PlatformReviewQueueItem {
  sessionId: string;
  iterationId: string;
  caseKey: string;
  caseTitle: string;
  /** The client and model the session ran as, in short text. */
  environment: string;
  result: "passed" | "failed";
  reason: PlatformReviewReason;
  digest: {
    prompt: string;
    toolCalls: string[];
    tokens?: number;
    error?: string;
  };
}

export interface PlatformReviewQueue {
  /** The number of sessions in the run. */
  total: number;
  items: PlatformReviewQueueItem[];
}

export interface PlatformSessionNote {
  id: string;
  sessionId: string;
  projectId?: string;
  run?: { kind: "eval" | "swarm"; id: string };
  authorUserId?: string;
  /** Set when an agent wrote it; such a note is `suggested` until a member keeps it. */
  viaClient?: string;
  kind: "note" | "nothing_to_note" | "suggested";
  anchor: PlatformReviewAnchor;
  body: string;
  createdAt: number;
  updatedAt: number;
}

export type PlatformReviewFindingStatus =
  "proposed" | "accepted" | "dismissed" | "merged";

export interface PlatformReviewFinding {
  id: string;
  projectId?: string;
  run: { kind: "eval" | "swarm"; id: string };
  status: PlatformReviewFindingStatus;
  source: "pipeline" | "agent" | "member";
  title: string;
  definition: string;
  /** Where the fix belongs, set when a member accepts the finding. */
  fixIn?: "server" | "client" | "test" | "unknown";
  noteIds: string[];
  sessionIds: string[];
  caseKeys: string[];
  createdAt: number;
  updatedAt: number;
}

/** A finding the run's own analysis suggested, with the member's decision row when there is one. */
export type PlatformReviewSuggestion = Record<string, unknown> & {
  id: string;
  title: string;
};

export interface PlatformReviewFindingInput {
  title: string;
  definition?: string;
  noteIds?: string[];
  sessionIds?: string[];
}
