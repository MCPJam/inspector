/**
 * The session review operations: read the queue of sessions to review from a
 * finished eval run, read and write notes on sessions, and propose findings.
 * Accepting or dismissing a finding is not here: only a member decides which
 * findings are real. Every one is behind the `session-review-enabled` flag,
 * which the backend answers.
 */
import { z } from "zod";
import type { PlatformOperation } from "./operations.js";
import {
  PROJECT_SELECTOR_DESCRIPTION,
  resolveProjectOrThrow,
  toSelectedProjectInfo,
} from "./operation-support.js";
import { noPermalink } from "./permalinks.js";
import { operationInputError } from "./resource-selectors.js";
import type { SelectedProjectInfo } from "./show-servers.js";
import type {
  PlatformReviewFinding,
  PlatformReviewQueue,
  PlatformReviewSuggestion,
  PlatformSessionNote,
} from "./review-types.js";

const text = z.string().trim().min(1);
const project = text.optional().describe(PROJECT_SELECTOR_DESCRIPTION);
const run = text.describe("The eval run's ID.");
const index = z.number().int().min(0);

const anchor = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("session") }),
    z.object({
      kind: z.literal("turn"),
      turnId: text.optional(),
      promptIndex: index,
    }),
    z.object({
      kind: z.literal("tool"),
      toolCallId: text.optional(),
      toolName: text,
      promptIndex: index.optional(),
    }),
    z.object({
      kind: z.literal("missing"),
      promptIndex: index.optional(),
      expected: text,
    }),
  ])
  .describe(
    "Where the note points: the whole session, one turn (promptIndex counts from 0), one tool call (by toolCallId or tool name), or a call that should have happened and did not (`expected` says which)."
  );

const queueInput = z.object({ project, run });
const listNotesInput = z.object({
  project,
  session: text
    .optional()
    .describe("A session's ID: its notes. Give this or `run`."),
  run: text
    .optional()
    .describe(
      "An eval run's ID: the notes on all of its sessions. Give this or `session`."
    ),
});
const addNoteInput = z.object({
  project,
  session: text.describe("The session's ID, as the review queue lists it."),
  anchor,
  body: z
    .string()
    .max(2000)
    .describe(
      "What you saw, in 2,000 characters or fewer. Empty only for `nothing_to_note`."
    ),
  kind: z
    .enum(["note", "nothing_to_note"])
    .optional()
    .describe(
      "`nothing_to_note` records that you read the session and found nothing wrong. Defaults to `note`."
    ),
});
const proposeInput = z.object({
  project,
  run,
  findings: z
    .array(
      z.object({
        title: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .describe("What is wrong, in one line."),
        definition: z
          .string()
          .max(1000)
          .optional()
          .describe(
            "What the finding covers and how to tell a session has it."
          ),
        noteIds: z.array(text).optional().describe("The notes that show it."),
        sessionIds: z
          .array(text)
          .optional()
          .describe("The sessions that show it."),
      })
    )
    .min(1)
    .max(20),
});
const listFindingsInput = z.object({
  project,
  run: text
    .optional()
    .describe(
      "An eval run's ID: its findings and the suggestions its analysis made."
    ),
  status: z
    .literal("accepted")
    .optional()
    .describe(
      "`accepted`: the project's accepted findings. Give this or `run`."
    ),
});

export type GetReviewQueueInput = z.infer<typeof queueInput>;
const updateNoteInput = z.object({
  project,
  note: text.describe(
    "The note's ID, from `add_session_note` or `list_session_notes`."
  ),
  body: z
    .string()
    .max(2000)
    .describe("The note's new text, in 2,000 characters or fewer."),
});
const removeNoteInput = z.object({
  project,
  note: text.describe(
    "The note's ID, from `add_session_note` or `list_session_notes`."
  ),
});

export type ListSessionNotesInput = z.infer<typeof listNotesInput>;
export type AddSessionNoteInput = z.infer<typeof addNoteInput>;
export type UpdateSessionNoteInput = z.infer<typeof updateNoteInput>;
export type RemoveSessionNoteInput = z.infer<typeof removeNoteInput>;
export type ProposeFindingsInput = z.infer<typeof proposeInput>;
export type ListReviewFindingsInput = z.infer<typeof listFindingsInput>;
type Scoped<T> = T & { project: SelectedProjectInfo };
export type GetReviewQueueResult = Scoped<
  PlatformReviewQueue & { summary: string }
>;
export type ListSessionNotesResult = Scoped<{ notes: PlatformSessionNote[] }>;
export type AddSessionNoteResult = Scoped<{ id: string }>;
export type UpdateSessionNoteResult = Scoped<{ id: string; updated: true }>;
export type RemoveSessionNoteResult = Scoped<{ id: string; removed: true }>;
export type ProposeFindingsResult = Scoped<{ findingIds: string[] }>;
export type ListReviewFindingsResult = Scoped<{
  historyCoverage: "bounded";
  findings: PlatformReviewFinding[];
  suggestions?: PlatformReviewSuggestion[];
}>;

const noLink = noPermalink(
  "no-addressable-resource",
  "Review lives in a tab of the run page, which a link needs the suite to name."
);

export const getReviewQueueOperation: PlatformOperation<
  GetReviewQueueInput,
  GetReviewQueueResult
> = {
  name: "get_review_queue",
  title: "Get the review queue of an eval run",
  description:
    "Read the sessions of a finished eval run that are worth a person's time, at most 30 (all of them when the run has 30 or fewer). Each has a digest: the first 300 characters of the prompt, the names of its tool calls in order, its token count and any error. About 60% are failed sessions, taken one failure group at a time, largest group first. Each case with a failed session also has a passed one, from another environment when there is one, and the rest are chosen at random. `reason` says why each was chosen. The same run gives the same queue every time. `summary` comes first and says how many sessions came back. Read a session in full only when its digest does not settle what happened.",
  readOnly: true,
  permalink: noLink,
  inputSchema: queueInput,
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const queue = await context.client.getReviewQueue(
      { projectId: project.id, runId: input.run },
      { signal: context.signal }
    );
    const summary = `${queue.items.length} sessions returned of ${queue.total} in the run. Each has a digest: the first prompt, its tool calls in order and any error.`;
    return { summary, ...queue, project: toSelectedProjectInfo(project) };
  },
};

export const listSessionNotesOperation: PlatformOperation<
  ListSessionNotesInput,
  ListSessionNotesResult
> = {
  name: "list_session_notes",
  title: "List the notes on sessions",
  description:
    "Read the notes written on one session, or on every session of an eval run. A note has an anchor (the session, a turn, a tool call, or a call that should have happened), a body, a kind (`note`, `nothing_to_note` or `suggested`, which an agent wrote and a member has not kept) and who wrote it.",
  readOnly: true,
  permalink: noLink,
  inputSchema: listNotesInput,
  async execute(input, context) {
    if ((input.session === undefined) === (input.run === undefined)) {
      throw operationInputError("Give exactly one of `session` and `run`.");
    }
    const { project } = await resolveProjectOrThrow(context, input.project);
    const listed = await context.client.listSessionNotes(
      { projectId: project.id, sessionId: input.session, runId: input.run },
      { signal: context.signal }
    );
    return { ...listed, project: toSelectedProjectInfo(project) };
  },
};

export const addSessionNoteOperation: PlatformOperation<
  AddSessionNoteInput,
  AddSessionNoteResult
> = {
  name: "add_session_note",
  title: "Add a note to a session",
  description:
    "Write a note on a session of an eval run: what went wrong or right, anchored to the session, a turn, a tool call or a call that should have happened. A note written here is stored as a suggestion until a member keeps it, and says it came from an agent. Use kind `nothing_to_note` to record that you read the session and found nothing.",
  readOnly: false,
  risk: "none",
  permalink: noPermalink("mutation-only"),
  inputSchema: addNoteInput,
  async execute(input, context) {
    const kind = input.kind ?? "note";
    if (kind === "note" && input.body.trim() === "") {
      throw operationInputError(
        "A note needs a body. Use kind `nothing_to_note` to record that there was nothing to say."
      );
    }
    const { project } = await resolveProjectOrThrow(context, input.project);
    const note = await context.client.addSessionNote(
      {
        projectId: project.id,
        sessionId: input.session,
        kind,
        anchor: input.anchor,
        body: input.body,
      },
      { signal: context.signal }
    );
    return { ...note, project: toSelectedProjectInfo(project) };
  },
};

export const updateSessionNoteOperation: PlatformOperation<
  UpdateSessionNoteInput,
  UpdateSessionNoteResult
> = {
  name: "update_session_note",
  title: "Edit a note on a session",
  description:
    "Replace the text of a note you wrote through an agent (the API, CLI or MCP). A note written in the app can be changed only there: add a note that corrects it instead. A `nothing_to_note` note keeps its kind; any other note needs a body.",
  readOnly: false,
  risk: "none",
  permalink: noPermalink("mutation-only"),
  inputSchema: updateNoteInput,
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const updated = await context.client.updateSessionNote(
      { projectId: project.id, noteId: input.note, body: input.body },
      { signal: context.signal }
    );
    return { ...updated, project: toSelectedProjectInfo(project) };
  },
};

export const removeSessionNoteOperation: PlatformOperation<
  RemoveSessionNoteInput,
  RemoveSessionNoteResult
> = {
  name: "remove_session_note",
  title: "Remove a note from a session",
  description:
    "Delete a note you wrote through an agent (the API, CLI or MCP). A note written in the app can be removed only there. A finding that cited the note keeps its other evidence.",
  readOnly: false,
  risk: "destructive",
  permalink: noPermalink("mutation-only"),
  inputSchema: removeNoteInput,
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const removed = await context.client.removeSessionNote(
      { projectId: project.id, noteId: input.note },
      { signal: context.signal }
    );
    return { ...removed, project: toSelectedProjectInfo(project) };
  },
};

export const proposeFindingsOperation: PlatformOperation<
  ProposeFindingsInput,
  ProposeFindingsResult
> = {
  name: "propose_findings",
  title: "Propose findings for an eval run",
  description:
    "Propose findings for a finished eval run: each is a one-line title, an optional definition (up to 1,000 characters) and the notes and sessions that show it. They are stored as proposed. A member accepts or dismisses each one and says where its fix belongs; nothing here can do that. Returns the ids of the findings written.",
  readOnly: false,
  risk: "none",
  permalink: noPermalink("mutation-only"),
  inputSchema: proposeInput,
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const written = await context.client.proposeReviewFindings(
      { projectId: project.id, runId: input.run, findings: input.findings },
      { signal: context.signal }
    );
    return { ...written, project: toSelectedProjectInfo(project) };
  },
};

export const listReviewFindingsOperation: PlatformOperation<
  ListReviewFindingsInput,
  ListReviewFindingsResult
> = {
  name: "list_review_findings",
  title: "List review findings",
  description:
    "Read the findings of one eval run, with the suggestions its own analysis made and any decision a member took on them, or (with `status` set to `accepted`) the project's accepted findings, newest first. An accepted finding says where its fix belongs: the server, the client, the test or unknown. This is a bounded history without continuation. Missing entries do not establish absence.",
  readOnly: true,
  permalink: noLink,
  inputSchema: listFindingsInput,
  async execute(input, context) {
    if ((input.run === undefined) === (input.status === undefined)) {
      throw operationInputError(
        "Give exactly one of `run` and `status` (`accepted`)."
      );
    }
    const { project } = await resolveProjectOrThrow(context, input.project);
    const listed = await context.client.listReviewFindings(
      { projectId: project.id, runId: input.run, status: input.status },
      { signal: context.signal }
    );
    return {
      ...listed,
      historyCoverage: "bounded",
      project: toSelectedProjectInfo(project),
    };
  },
};
