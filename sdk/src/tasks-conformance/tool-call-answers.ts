/**
 * Saved answers on the 2026-07-28 wire.
 *
 * A run that answers questions is a client that supports elicitation, so it
 * MUST declare `elicitation` on each request (client/elicitation.mdx:51).
 * Without that a server MUST NOT ask (basic/patterns/mrtr.mdx:246), and the
 * checks that grade a question have nothing to grade.
 *
 * Once it is declared, a server may ask in two places (ext-tasks
 * tasks.md:591):
 *
 * - while the task runs. `runInputRequiredLeg` answers with `tasks/update`.
 * - at the `tools/call` itself, before it makes a task. Answered here, through
 *   the client's own loop, which sends the call again with the answers.
 */

import {
  isMaxRoundsExceeded,
  MrtrInputValidationError,
  type InputResponses,
  type MrtrInputCollector,
} from "../mcp-client-manager/mrtr-driver.js";
import type { MCPServerConfig } from "../mcp-client-manager/index.js";
import { sameInputRequest } from "./input-request-keys.js";
import {
  isPinnedToLegacyTasks,
  usableAnswers,
} from "./input-required-result.js";
import { describeAnswersGap } from "./task-operations.js";

/**
 * Answers what the server asks at the tool call, or `undefined` for a run with
 * no usable answer, or one pinned to 2025-11-25, which answers over
 * `tasks/result`.
 *
 * It never invents an answer. When the saved ones cannot satisfy the server it
 * throws, and the call stops there: see {@link toolCallAnswersGap}.
 */
export function toolCallAnswersFor(config: {
  serverConfig: MCPServerConfig;
  inputResponses?: Record<string, unknown>;
}): MrtrInputCollector | undefined {
  const answers = usableAnswers(config.inputResponses);
  if (answers.length === 0 || isPinnedToLegacyTasks(config)) return undefined;
  /**
   * For each tool call, the keys answered so far with the request they held. A
   * new call starts over: a server may ask every call the same.
   */
  const answeredByCall = new Map<string, Map<string, unknown>>();

  return async ({ state, inputRequests, signal }) => {
    signal?.throwIfAborted();
    const answered =
      answeredByCall.get(state.opId) ?? new Map<string, unknown>();
    answeredByCall.set(state.opId, answered);
    const requests = Object.entries(inputRequests);
    // A server may ask again until it has what it needs (mrtr.mdx:247). The
    // saved answer stays the same, so the same question would never end.
    if (
      requests.every(
        ([key, request]) =>
          answered.has(key) && sameInputRequest(answered.get(key), request)
      )
    ) {
      const keys = requests.map(([key]) => JSON.stringify(key)).join(", ");
      throw new MrtrInputValidationError(
        `The tool asked for ${keys} again after this check answered, and made no task. Change the answers in setup, then run again.`
      );
    }
    const responses = Object.fromEntries(
      answers.filter(([key]) => Object.hasOwn(inputRequests, key))
    );
    const problem = describeAnswersGap(inputRequests, responses);
    if (problem) {
      throw new MrtrInputValidationError(
        `The tool asked for input before making a task, and the saved answers don't fit: ${problem}. Fix the answers in setup, then run again.`
      );
    }
    for (const [key, request] of requests) answered.set(key, request);
    return responses as InputResponses;
  };
}

/**
 * Why the saved answers did not get the call through, when that is what
 * stopped it. Setup to fix, never a server fault: a server may ask, and ask
 * again, as often as it needs, and the cap on rounds is this client's own.
 */
export function toolCallAnswersGap(error: unknown): string | undefined {
  if (error instanceof MrtrInputValidationError) return error.message;
  return isMaxRoundsExceeded(error)
    ? "The tool kept asking for input and made no task. Change the answers or the tool in setup, then run again."
    : undefined;
}

/**
 * The server config for a run that answers on this wire: the one given, plus
 * form-mode elicitation.
 *
 * Form mode only, whatever the host profile says: a saved answer cannot visit
 * a web page for someone, so declaring URL mode would invite a question this
 * run cannot answer. The same goes for a profile that turns the ask-and-retry
 * loop off: this run does answer.
 */
export function serverConfigForToolCallAnswers(
  serverConfig: MCPServerConfig
): MCPServerConfig {
  const { clientCapabilities, modernClientCapabilities, eraCapabilities } =
    serverConfig;
  const elicitation = { form: {} };
  return {
    ...serverConfig,
    supportsMrtr: true,
    // An exact set is advertised as written, so it has to be in there.
    ...(clientCapabilities
      ? { clientCapabilities: { ...clientCapabilities, elicitation } }
      : {}),
    // Replaces the set above on this wire, now that something answers.
    ...(modernClientCapabilities
      ? {
          modernClientCapabilities: {
            ...modernClientCapabilities,
            elicitation,
          },
        }
      : {}),
    eraCapabilities: {
      ...eraCapabilities,
      modern: { ...eraCapabilities?.modern, elicitation },
    },
  };
}
