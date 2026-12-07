import { isVendorAccountModel } from "@/shared/model-provider";
import { claudeWebOrgKeysRefusal } from "@/shared/claude-web-models";
import type { ChatTransport, UIMessage } from "ai";
import type { ModelDefinition } from "@/shared/types";
import {
  isOrgKeysDisallowedRow,
  orgKeysDisallowedNotice,
} from "@/components/chat-v2/shared/available-models";
import {
  ORG_KEYS_MODEL_REASON,
  ORG_POLICY_LOADING_REASON,
} from "@/lib/org-keys-refusal";

export function orgPolicySendRefusal(
  model: ModelDefinition,
  pending: boolean,
  requireOrgKeys = false,
): string {
  if (pending) return ORG_POLICY_LOADING_REASON;
  const claudeWeb = claudeWebOrgKeysRefusal({ requireOrgKeys, modelId: String(model.id) });
  if (claudeWeb) return claudeWeb;
  if (isVendorAccountModel(String(model.id)) && model.disabledReason) return model.disabledReason;
  return isOrgKeysDisallowedRow(model)
    ? orgKeysDisallowedNotice(model)
    : ORG_KEYS_MODEL_REASON;
}

export function orgPolicyBlocksChatSend(args: {
  pending: boolean;
  requireOrgKeys: boolean;
  selectedModel: ModelDefinition;
  availableModels: readonly ModelDefinition[];
}): boolean {
  const { selectedModel: model } = args;
  if (args.pending || isOrgKeysDisallowedRow(model)) return true;
  if (claudeWebOrgKeysRefusal({ requireOrgKeys: args.requireOrgKeys, modelId: String(model.id) }))
    return true;
  if (isVendorAccountModel(String(model.id)))
    return model.disabled === true || !args.availableModels.some((row) =>
      row.id === model.id && row.disabled !== true);
  if (!args.requireOrgKeys) return false;
  return (
    model.disabled === true ||
    !model.orgProvider?.id ||
    !args.availableModels.some(
      (row) =>
        row.disabled !== true &&
        row.id === model.id &&
        row.orgProvider?.id === model.orgProvider?.id,
    )
  );
}

/** The final boundary for sends, including retries and automatic tool turns. */
export function orgPolicyChatTransport(
  getTransport: () => ChatTransport<UIMessage>,
  getPolicy: () => {
    blocked: boolean;
    pending: boolean;
    model: ModelDefinition;
    requireOrgKeys?: boolean;
  },
): ChatTransport<UIMessage> {
  return {
    async sendMessages(options) {
      const policy = getPolicy();
      if (policy.blocked)
        throw new Error(orgPolicySendRefusal(policy.model, policy.pending, policy.requireOrgKeys));
      return getTransport().sendMessages(options);
    },
    reconnectToStream: (options) => getTransport().reconnectToStream(options),
  };
}
