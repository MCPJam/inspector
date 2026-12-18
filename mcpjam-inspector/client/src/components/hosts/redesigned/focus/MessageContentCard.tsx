import { Switch } from "@mcpjam/design-system/switch";
import { MESSAGE_CONTENT_TYPES } from "@/lib/apps-capability-dimensions";
import {
  hostCapabilitiesOverrideToMatrix,
  resolveEffectiveHostCapabilities,
  setMcpAppsOverridesOnDraft,
  type HostConfigInputV2,
} from "@/lib/client-config-v2";
import { hostSupportsWidgetRendering } from "@/lib/host-capabilities";

type MessageKey = (typeof MESSAGE_CONTENT_TYPES)[number][0];

export function MessageContentCard({
  draft,
  onDraftChange,
}: {
  draft: HostConfigInputV2;
  onDraftChange: (
    update: (prev: HostConfigInputV2) => HostConfigInputV2,
  ) => void;
}) {
  const { message } = resolveEffectiveHostCapabilities({
    hostStyle: draft.hostStyle,
    profile: draft.mcpProfile,
    hostCapabilitiesOverride: draft.hostCapabilitiesOverride,
  });
  const enabled =
    !!message &&
    hostSupportsWidgetRendering(draft.clientCapabilities, {
      hostStyle: draft.hostStyle,
    });

  function setContent(key: MessageKey, checked: boolean) {
    onDraftChange((prev) => {
      const matrix = prev.mcpProfile?.apps?.mcpAppsOverrides;
      const legacy = matrix
        ? undefined
        : hostCapabilitiesOverrideToMatrix(prev.hostCapabilitiesOverride);
      const overrides = { ...(matrix ?? legacy) };
      const content = { ...overrides.messageContent };
      const preset = resolveEffectiveHostCapabilities({
        hostStyle: prev.hostStyle,
        profile: {
          profileVersion: 1,
          apps: { mcpAppsOverrides: { message: true } },
        },
      });
      if (checked === !!preset.message?.[key]) delete content[key];
      else content[key] = checked;
      if (Object.keys(content).length) overrides.messageContent = content;
      else delete overrides.messageContent;
      return setMcpAppsOverridesOnDraft(
        legacy ? { ...prev, hostCapabilitiesOverride: undefined } : prev,
        Object.keys(overrides).length ? overrides : undefined,
      );
    });
  }

  return (
    <section className="rounded-[10px] border border-border bg-background">
      <div className="px-3.5 py-2.5">
        <div className="text-[12px] font-medium">ui/message</div>
        <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
          Which content types the host accepts from a widget via ui/message.
        </p>
      </div>
      {MESSAGE_CONTENT_TYPES.map(([key, label]) => (
        <div
          key={key}
          className="flex items-center justify-between gap-3 border-t border-border/50 px-3.5 py-2"
        >
          <span className="text-[12px]">{label}</span>
          <Switch
            disabled={!enabled}
            checked={enabled && !!message?.[key]}
            onCheckedChange={(checked) => setContent(key, checked)}
            aria-label={`ui/message (${label})`}
          />
        </div>
      ))}
    </section>
  );
}
