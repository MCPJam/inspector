import { z } from "zod";
import type { MrtrInputCollector } from "@mcpjam/sdk";
import {
  createStrictElicitationContentValidator,
  validateEmbeddedClientRequest,
} from "@mcpjam/sdk";
import {
  inputAnswerResult,
  matchInputAnswer,
  type InputAnswer,
} from "@mcpjam/sdk/contract";

export interface BoundedFormCall {
  server: string;
  tool: string;
  pending?: {
    operationId: string;
    key: string;
    message: string;
    schema: unknown;
  };
}

const validate = createStrictElicitationContentValidator();
const formRequest = z.strictObject({
  mode: z.literal("form").optional(),
  message: z.string().max(8192),
  requestedSchema: z.record(z.string(), z.unknown()),
});

/** The configured Suite supports exactly one core form on its admitted tools/call. */
export async function collectBoundedEvalForm(
  call: BoundedFormCall,
  answers: readonly InputAnswer[],
  { state, inputRequests, signal }: Parameters<MrtrInputCollector>[0],
): ReturnType<MrtrInputCollector> {
  signal?.throwIfAborted();
  const entries = Object.entries(inputRequests);
  const [entry] = entries;
  if (
    call.pending ||
    !entry ||
    entries.length !== 1 ||
    state.method !== "tools/call" ||
    state.originalParams.name !== call.tool
  ) {
    throw new Error("This suite expects one form for its approved tool call.");
  }
  const [key, request] = entry;
  const parsed = formRequest.safeParse(request.params);
  if (
    request.method !== "elicitation/create" ||
    !parsed.success ||
    !validateEmbeddedClientRequest(request.method, request.params).ok
  ) {
    throw new Error("This suite can answer only a core MCP form.");
  }
  const p = parsed.data;
  const match = matchInputAnswer(answers, {
    server: call.server,
    tool: call.tool,
    message: p.message,
  });
  if (!match) throw new Error("Add a matching form reply to this suite case.");
  const response = inputAnswerResult(match.answer);
  if (
    response.action === "accept" &&
    (JSON.stringify(response.content ?? {}).includes("{{secret:") ||
      !validate(p.requestedSchema, response.content ?? {}).valid)
  ) {
    throw new Error(
      "The saved reply must contain non-secret values that match the requested form.",
    );
  }
  call.pending = {
    operationId: state.opId,
    key,
    message: p.message,
    schema: p.requestedSchema,
  };
  return { [key]: response };
}
