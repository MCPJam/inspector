import type { PluginMessageIntent } from "@/shared/plugin-message";

export type AppMessageReplyState = "busy" | "ready" | "interrupted";

export type AppMessageSender = (
  intent: PluginMessageIntent,
  isLive: () => boolean,
  signal?: AbortSignal,
) => Promise<boolean | { applied: Promise<unknown> }>;
