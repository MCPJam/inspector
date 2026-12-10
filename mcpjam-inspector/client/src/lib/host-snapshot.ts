import type { HostConfigDtoV2 } from "@/lib/client-config-v2";
import { findHostStyle } from "@/lib/client-styles";
import {
  WEB_CLIENT_TEMPLATE_IDS,
  WEB_CLIENT_VENDORS,
  webClientVendorForRuntime,
  type WebClientVendor,
} from "@/shared/web-clients";

export type HostSnapshot = Pick<
  HostConfigDtoV2,
  "hostStyle" | "hostCapabilitiesOverride" | "chatUiOverride" | "mcpProfile"
> & Partial<Pick<HostConfigDtoV2, "hostContext">>;

/**
 * The chat each web client drives. Claude web and ChatGPT web keep their own
 * client ids (`web-claude`, `web-chatgpt`), which name no host style, so their
 * transcripts read as the vendor's own chat.
 */
const WEB_CLIENT_CHAT_STYLES: Record<WebClientVendor, string> = {
  claude: "claude",
  chatgpt: "chatgpt",
};

function webClientChatStyle(hostStyle: string): string | undefined {
  const vendor = WEB_CLIENT_VENDORS.find(
    (each) => WEB_CLIENT_TEMPLATE_IDS[each] === hostStyle,
  );
  return vendor ? WEB_CLIENT_CHAT_STYLES[vendor] : undefined;
}

/** A run's persisted preset identity; unknown styles must not become MCPJam. */
export function hostSnapshotFromStyle(
  hostStyle: string | null | undefined,
): HostSnapshot | null {
  const trimmed = hostStyle?.trim();
  const style = trimmed && (webClientChatStyle(trimmed) ?? trimmed);
  return style && findHostStyle(style) ? { hostStyle: style } : null;
}

/**
 * The host a run's transcript renders in. A web client's run always has one:
 * when its client names no known style, its vendor's chat, read from the
 * model id the run used (`claude-web/default`). Any other run keeps the
 * strict lookup, so an unknown style still reads as unavailable.
 */
export function runHostSnapshot(run: {
  hostStyle?: string | null;
  modelIds: ReadonlyArray<string | null | undefined>;
}): HostSnapshot | null {
  const known = hostSnapshotFromStyle(run.hostStyle);
  if (known) return known;
  const vendor = run.modelIds
    .map((modelId) => webClientVendorForRuntime(modelId?.trim().split("/")[0]))
    .find((each) => each !== undefined);
  return vendor ? hostSnapshotFromStyle(WEB_CLIENT_CHAT_STYLES[vendor]) : null;
}

/**
 * Extract the playground card's host-snapshot from a full host config DTO.
 * Centralizes the projection so multi-host callers don't reach into
 * arbitrary DTO fields. Returns a fresh object — no aliasing — but does
 * NOT deep-clone the inner records (the card treats them as read-only).
 */
export function snapshotFromHostConfig(config: HostConfigDtoV2): HostSnapshot {
  return {
    hostStyle: config.hostStyle,
    hostContext: config.hostContext,
    hostCapabilitiesOverride: config.hostCapabilitiesOverride,
    chatUiOverride: config.chatUiOverride,
    mcpProfile: config.mcpProfile,
  };
}
