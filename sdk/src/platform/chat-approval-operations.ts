import { z } from "zod";
import type { PlatformOperation } from "./operations.js";
import type { PlatformChatApprovalState } from "./chat-turn-approval-types.js";
import { derivePermalinks } from "./permalinks.js";

const input = z.object({ turnId: z.string().min(1) });
export const getChatTurnApprovalsOperation: PlatformOperation<
  z.infer<typeof input>,
  PlatformChatApprovalState
> = {
  name: "get_chat_turn_approvals",
  title: "Read tool approvals for an API turn",
  description:
    "Read the pending tool calls and recorded decisions with the project API key that started the hosted turn.",
  readOnly: true,
  permalink: derivePermalinks((result) => [
    { type: "chat_session", id: result.sessionId, projectId: result.projectId },
  ]),
  inputSchema: input,
  execute: ({ turnId }, { client, signal }) =>
    client.getChatTurnApprovals(turnId, { signal }),
};
