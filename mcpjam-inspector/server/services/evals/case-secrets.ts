import { UNNAMED_SECRET, type InputAnswer } from "@mcpjam/sdk/contract";
import type { InteractAction, TestStep } from "@/shared/steps";
import { secretNamesIn, substituteSecrets } from "../../utils/secrets/secret-placeholders";
import { resolveSecretNames, type AgentStepSecrets, type SecretUse } from "./agent-step/secrets";

/**
 * `{{secret:NAME}}` in a case's scripted typing and saved replies: what a
 * recording leaves as `{{secret:?}}` until its author names a project secret.
 * Read once before the case runs, by name, as an agent step reads its own;
 * the value is typed or sent, and every record keeps the placeholder.
 */

const CASE: SecretUse = { cant: "the case can't use", shownIn: "what the run records" };
const NAME_IT = `Replace it with {{secret:NAME}}, naming a project secret, then run the case again.`;

type TypeAction = Extract<InteractAction, { kind: "type" }>;

function typedActions(steps: readonly TestStep[]): TypeAction[] {
  return steps.flatMap((step) => (step.kind === "interact" && step.action.kind === "type" ? [step.action] : []));
}

function replyTexts(answer: InputAnswer): string[] {
  return Object.values(answer.content ?? {}).flatMap((value) =>
    typeof value === "string" ? [value] : Array.isArray(value) ? value : [],
  );
}

function typedInto(action: TypeAction): string {
  const { role, text, testId, css } = action.target;
  return `The value typed into "${role?.name ?? text ?? testId ?? css ?? role?.role}"`;
}

function replyTo(answer: InputAnswer): string {
  if (answer.message) return `The reply to "${answer.message}"`;
  return answer.tool ? `The reply to ${answer.tool}'s question` : "A saved reply";
}

/**
 * The values of every project secret the case's typing, replies and agent
 * steps name, read up front so every record is scrubbed of them from the start, or
 * the one plain reason it can't run: a `{{secret:?}}` nobody named, a secret
 * this run can't read, or a reply a harness would answer, since a harness's
 * own connection can't read project secrets. No placeholders, no read.
 */
export async function resolveCaseSecrets(args: {
  steps: readonly TestStep[];
  inputAnswers?: readonly InputAnswer[];
  secrets?: AgentStepSecrets;
  repliesAnsweredElsewhere?: boolean;
}): Promise<{ values: ReadonlyMap<string, string> } | { failure: string }> {
  const typed = typedActions(args.steps);
  const answers = args.inputAnswers ?? [];
  const unnamedTyping = typed.find((action) => action.text.includes(UNNAMED_SECRET));
  if (unnamedTyping) return { failure: `${typedInto(unnamedTyping)} is still ${UNNAMED_SECRET}. ${NAME_IT}` };
  const unnamedReply = answers.find((answer) => replyTexts(answer).some((text) => text.includes(UNNAMED_SECRET)));
  if (unnamedReply) return { failure: `${replyTo(unnamedReply)} is still ${UNNAMED_SECRET}. ${NAME_IT}` };
  if (args.repliesAnsweredElsewhere) {
    for (const answer of answers) {
      const [name] = replyTexts(answer).flatMap(secretNamesIn);
      if (name) {
        return {
          failure: `${replyTo(answer)} uses {{secret:${name}}}, which MCPJam can't fill in for a harness yet. Run the case on a host without a harness.`,
        };
      }
    }
  }
  const instructions = args.steps.flatMap((step) => (step.kind === "agent" ? [step.instruction] : []));
  const names = [...new Set([...typed.map((action) => action.text), ...answers.flatMap(replyTexts), ...instructions].flatMap(secretNamesIn))];
  const resolved = await resolveSecretNames(names, args.secrets, CASE);
  return "failure" in resolved ? resolved : { values: resolved.values };
}

/**
 * A type action with its secrets' values in, and the text its record shows;
 * `undefined` when it names none.
 */
export function withTypedSecrets(
  action: InteractAction,
  values: ReadonlyMap<string, string>,
): { action: TypeAction; shownText: string } | undefined {
  if (action.kind !== "type" || secretNamesIn(action.text).length === 0) return undefined;
  const text = substituteSecrets(action.text, values);
  // Every name was read before the case ran, so none is missing here.
  if (text === null) throw new Error("A project secret this step types was not read before the case ran.");
  return { action: { ...action, text }, shownText: action.text };
}
