import { isRecord } from "./forwarding-wire";
import {
  extractToolCallsFromConversation,
  webLedgerIncomplete,
} from "@/shared/eval-tool-call-projection";

export type EchoObservation = {
  marker: string;
  messages: readonly unknown[];
  answer: string;
  /** All tools/call observations for this attempt, including retries. */
  upstream:
    | readonly { name: unknown; arguments: unknown; reply?: string }[]
    | null;
};

/** Echo alone has an independent recorder. A customer's server does not. */
export function gradeWebEcho({
  marker,
  messages,
  answer,
  upstream,
}: EchoObservation) {
  if (!upstream || webLedgerIncomplete(messages)) return "inconclusive";
  const calls = extractToolCallsFromConversation({ messages });
  const receipt = upstream[0];
  if (
    !marker ||
    calls.length !== 1 ||
    upstream.length !== 1 ||
    receipt?.name !== "echo"
  )
    return "fail";
  const matches = (args: unknown) => isRecord(args) && args.message === marker;
  const [call] = calls;
  if (
    call?.toolName !== "echo" ||
    call.inexactArguments ||
    !matches(call.arguments) ||
    !matches(receipt.arguments)
  )
    return "fail";
  if (!receipt.reply) return "inconclusive";
  return answer
    .split(/\r?\n/)
    .some((line) => line.trim() === "echo said: " + receipt.reply)
    ? "pass"
    : "fail";
}
