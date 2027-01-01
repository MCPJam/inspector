import { z } from "zod";
import type {
  IterationTranscript,
  Predicate,
  TranscriptClientDecision,
} from "./types.js";

type DecisionPredicate = Extract<
  Predicate,
  { type: "serverAsked" | "approvalDecided" }
>;

/**
 * Same cap as a saved reply's `content` (`MAX_INPUT_ANSWER_CONTENT_CHARS` in
 * the SDK's `contract/input-answers.ts`), which this package cannot import.
 */
const MAX_ANSWER_FIELDS_CHARS = 4000;

/**
 * `serverAsked.answer`: how a question must have been answered to count.
 * `fields` are the accepted form's values, with a saved reply's value types
 * and limit. Mirrored by the backend's `serverAskedAnswerValidator`.
 */
export const serverAskedAnswerSchema = z
  .strictObject({
    action: z.enum(["accept", "decline", "cancel"]),
    fields: z
      .record(
        z.string(),
        z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])
      )
      .optional(),
  })
  .superRefine(({ action, fields }, ctx) => {
    if (fields === undefined) return;
    const issue = (message: string) =>
      ctx.addIssue({ code: "custom", path: ["fields"], message });
    if (action !== "accept") {
      issue(
        'answer.fields is only allowed when answer.action is "accept". Remove the fields, or set the action to "accept".'
      );
    }
    if (Object.keys(fields).length === 0) {
      issue(
        "answer.fields must name at least one field. Remove it to count any accepted answer."
      );
    }
    if (JSON.stringify(fields).length > MAX_ANSWER_FIELDS_CHARS) {
      issue(
        `answer.fields may be ${MAX_ANSWER_FIELDS_CHARS} characters at most. Shorten the values.`
      );
    }
  });
export type ServerAskedAnswer = z.infer<typeof serverAskedAnswerSchema>;

const OUTCOME_OF_ACTION = {
  accept: "accepted",
  decline: "declined",
  cancel: "cancelled",
} as const;

/** A sent value against an expected one: lists compare in order. */
function sameValue(sent: unknown, expected: unknown): boolean {
  if (!Array.isArray(expected)) return sent === expected;
  return (
    Array.isArray(sent) &&
    sent.length === expected.length &&
    expected.every((item, index) => sent[index] === item)
  );
}

function answeredAs(
  decision: Extract<TranscriptClientDecision, { kind: "question" }>,
  answer: ServerAskedAnswer
): boolean {
  if (decision.outcome !== OUTCOME_OF_ACTION[answer.action]) return false;
  const sent = decision.content ?? {};
  return Object.entries(answer.fields ?? {}).every(
    ([field, value]) =>
      Object.hasOwn(sent, field) && sameValue(sent[field], value)
  );
}

/** `accept with part = "cad://parts/washer-m6"`, for reasons and check labels. */
export function describeAnswer(answer: ServerAskedAnswer): string {
  const fields = Object.entries(answer.fields ?? {}).map(
    ([field, value]) => `${field} = ${JSON.stringify(value)}`
  );
  return fields.length
    ? `${answer.action} with ${fields.join(", ")}`
    : answer.action;
}

const questions = (count: number) =>
  `${count} ${count === 1 ? "question" : "questions"}`;

/**
 * Grades the two client-decision checks against the iteration's recorded
 * questions and approvals. A transcript without the channel fails closed: a
 * run that couldn't record decisions has not shown that one happened.
 */
export function judgeClientDecisions(
  predicate: DecisionPredicate,
  transcript: IterationTranscript
): { passed: boolean; reason: string } {
  const decisions = transcript.clientDecisions;
  if (decisions === undefined) {
    return {
      passed: false,
      reason: "this run recorded no client decisions to check",
    };
  }
  const minCount = predicate.minCount ?? 1;
  const fromServer = (server: string | undefined) =>
    predicate.server === undefined || predicate.server === server;
  if (predicate.type === "serverAsked") {
    const asked = decisions.filter(
      (decision): decision is Extract<typeof decision, { kind: "question" }> =>
        decision.kind === "question" &&
        fromServer(decision.server) &&
        decision.message.includes(predicate.messageContains)
    );
    const answer = predicate.answer;
    const counted = answer
      ? asked.filter((decision) => answeredAs(decision, answer)).length
      : asked.length;
    const reason = `asked ${questions(asked.length)} containing "${
      predicate.messageContains
    }"${predicate.server ? ` from ${predicate.server}` : ""}${
      answer ? `; ${counted} answered ${describeAnswer(answer)}` : ""
    }`;
    return counted >= minCount
      ? { passed: true, reason }
      : { passed: false, reason: `${reason}; expected at least ${minCount}` };
  }
  const decided = decisions.filter(
    (decision) =>
      decision.kind === "approval" &&
      decision.tool === predicate.toolName &&
      fromServer(decision.server) &&
      decision.outcome === predicate.decision
  );
  const subject = `call to ${predicate.toolName}${
    predicate.server ? ` on ${predicate.server}` : ""
  } ${predicate.decision}`;
  return decided.length >= minCount
    ? { passed: true, reason: `${decided.length} ${subject}` }
    : {
        passed: false,
        reason: `${decided.length} ${subject}; expected at least ${minCount}`,
      };
}
