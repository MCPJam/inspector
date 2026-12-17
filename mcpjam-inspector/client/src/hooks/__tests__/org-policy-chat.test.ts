import { expect, it, vi } from "vitest";
import type { ModelDefinition } from "@/shared/types";
import { CLAUDE_WEB_ORG_KEYS_REASON } from "@/shared/claude-web-models";
import {
  orgPolicyBlocksChatSend,
  orgPolicyChatTransport,
  orgPolicySendRefusal,
} from "../org-policy-chat";

const personal: ModelDefinition = {
  id: "gpt-5",
  name: "GPT-5",
  provider: "openai",
};
const organization: ModelDefinition = {
  ...personal,
  orgProvider: { id: "org-connection", providerKey: "openai" },
};

it("refuses an unresolved pinned personal row even with a different lock reason", () => {
  expect(
    orgPolicyBlocksChatSend({
      pending: false,
      requireOrgKeys: true,
      selectedModel: { ...personal, disabled: true, disabledReason: "Sign in" },
      availableModels: [organization],
    }),
  ).toBe(true);
  expect(
    orgPolicyBlocksChatSend({
      pending: false,
      requireOrgKeys: true,
      selectedModel: organization,
      availableModels: [organization],
    }),
  ).toBe(false);
});

it("checks current policy at transport dispatch, including automatic follow-ups", async () => {
  const sendMessages = vi.fn(async () => new ReadableStream());
  const state = { blocked: false, pending: false, model: personal };
  const transport = orgPolicyChatTransport(
    () => ({ sendMessages, reconnectToStream: async () => null }),
    () => state,
  );
  const options = {
    trigger: "submit-message" as const,
    chatId: "chat",
    messages: [],
  };
  await transport.sendMessages(options);
  state.blocked = true;
  await expect(transport.sendMessages(options)).rejects.toThrow("organization");
  expect(sendMessages).toHaveBeenCalledTimes(1);
});


it("admits only an available Cursor account model under the own-key policy", () => {
  const cursor: ModelDefinition = { id: "cursor/mini", name: "Mini", provider: "cursor", hosted: false };
  const args = { pending: false, requireOrgKeys: true, selectedModel: cursor, availableModels: [cursor] };
  expect(orgPolicyBlocksChatSend(args)).toBe(false);
  expect(orgPolicyBlocksChatSend({ ...args, availableModels: [] })).toBe(true);
  expect(orgPolicyBlocksChatSend({ ...args, selectedModel: { ...cursor, disabled: true } })).toBe(true);
});

it("refuses a Claude web model while the organization requires its own keys, and says why", async () => {
  const opus: ModelDefinition = { id: "claude-web/opus-5.5", name: "Opus 5.5", provider: "anthropic", hosted: false };
  const args = { pending: false, requireOrgKeys: true, selectedModel: opus, availableModels: [opus] };
  expect(orgPolicyBlocksChatSend(args)).toBe(true);
  expect(orgPolicySendRefusal(opus, false, true)).toBe(CLAUDE_WEB_ORG_KEYS_REASON);
  const sendMessages = vi.fn(async () => new ReadableStream());
  const transport = orgPolicyChatTransport(
    () => ({ sendMessages, reconnectToStream: async () => null }),
    () => ({ blocked: true, pending: false, model: opus, requireOrgKeys: true }),
  );
  await expect(
    transport.sendMessages({ trigger: "submit-message", chatId: "chat", messages: [] }),
  ).rejects.toThrow(CLAUDE_WEB_ORG_KEYS_REASON);
  expect(sendMessages).not.toHaveBeenCalled();
  // Without the policy it runs on the project's claude.ai account as before.
  expect(orgPolicyBlocksChatSend({ ...args, requireOrgKeys: false })).toBe(false);
  expect(orgPolicyBlocksChatSend({ ...args, requireOrgKeys: false, availableModels: [] })).toBe(true);
});
