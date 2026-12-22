import { useMemo, useState } from "react";
import { Switch } from "@mcpjam/design-system/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import {
  isMcpProfileEmpty,
  type HostConfigInputV2,
  type HostConfigMcpProfileV1,
} from "@/lib/client-config-v2";
import { useHostCatalog } from "@/lib/host-compat/use-host-catalog";
import { hostConfigField } from "@/lib/host-config-field-schema";
import { buildPresetCompareEntries } from "../../comparison/host-compare-presets";
import { caniuseFieldHasPresetData } from "../../comparison/caniuse-capability-catalog";

type Draft = HostConfigInputV2;
type DraftChange = (updater: (prev: Draft) => Draft) => void;
type AppToolsKey = "mcpApps" | "webmcp";

// The saved snapshot survives tab switches. Standalone editors without a
// snapshot use the draft they mounted with.
function useSavedProfile(draft: Draft, savedDraft?: Draft) {
  const [initial] = useState(draft.mcpProfile);
  return savedDraft ? savedDraft.mcpProfile : initial;
}

const excludedTemplateIds = new Set(["mcpjam"]);

function useOtherClients() {
  const { catalog } = useHostCatalog();
  return useMemo(
    () =>
      catalog
        ? buildPresetCompareEntries(catalog, { excludedTemplateIds }).subjects
        : {},
    [catalog],
  );
}

// Keep an explicit setting once saved. Deleting a saved false on re-enable
// would hide the switch when no other client has reported the capability.
// A draft that started unset can still round-trip without creating an override.
export function withAppTools(
  prev: Draft,
  key: AppToolsKey,
  on: boolean,
  keepExplicit = false,
): Draft {
  const base: HostConfigMcpProfileV1 = prev.mcpProfile ?? { profileVersion: 1 };
  const apps = { ...(base.apps ?? {}) };
  const appTools = { ...(apps.appTools ?? {}) };
  if (!on) appTools[key] = false;
  else if (appTools[key] === true || keepExplicit) appTools[key] = true;
  else delete appTools[key];
  if (Object.keys(appTools).length > 0) apps.appTools = appTools;
  else delete apps.appTools;
  const updated: HostConfigMcpProfileV1 = {
    ...base,
    apps: Object.keys(apps).length > 0 ? apps : undefined,
  };
  return {
    ...prev,
    mcpProfile: isMcpProfileEmpty(updated) ? undefined : updated,
  };
}

/** Write `mcpProfile.webmcp` with the same rules as {@link withAppTools}. */
export function withWebmcp(
  prev: Draft,
  on: boolean,
  keepExplicit = false,
): Draft {
  const base: HostConfigMcpProfileV1 = prev.mcpProfile ?? { profileVersion: 1 };
  const updated: HostConfigMcpProfileV1 = { ...base };
  if (!on) updated.webmcp = false;
  else if (updated.webmcp === true || keepExplicit) updated.webmcp = true;
  else delete updated.webmcp;
  return {
    ...prev,
    mcpProfile: isMcpProfileEmpty(updated) ? undefined : updated,
  };
}

/** A switch row; unset values get the "not yet tested" tooltip. */
export function CapabilitySwitchRow({
  label,
  stored,
  onChange,
}: {
  label: string;
  stored: boolean | undefined;
  onChange: (on: boolean) => void;
}) {
  const toggle = (
    <Switch
      checked={stored !== false}
      onCheckedChange={onChange}
      aria-label={label}
    />
  );
  return (
    <div className="flex items-center justify-between gap-3 px-3.5 py-2">
      <span className="text-[12px]">{label}</span>
      <Tooltip>
        <TooltipTrigger asChild>{toggle}</TooltipTrigger>
        {stored === undefined && (
          <TooltipContent
            variant="muted"
            side="top"
            sideOffset={4}
            className="max-w-[260px] leading-snug"
          >
            Not yet tested on this client. On by default.
          </TooltipContent>
        )}
      </Tooltip>
    </div>
  );
}

/**
 * Whether the model can call tools an MCP App's view offers. A row shows once
 * a client other than MCPJam has been measured for it, or when this client
 * already stores a value: a switch someone set another way (the API, a
 * duplicated client) must stay visible so it can be undone.
 */
export function AppToolsCard({
  draft,
  savedDraft,
  onDraftChange,
}: {
  draft: Draft;
  savedDraft?: Draft;
  onDraftChange: DraftChange;
}) {
  const stored = draft.mcpProfile?.apps?.appTools;
  const others = useOtherClients();
  const saved = useSavedProfile(draft, savedDraft)?.apps?.appTools;
  const showMcpApps =
    stored?.mcpApps !== undefined ||
    caniuseFieldHasPresetData(hostConfigField("appTools.mcpApps"), others);
  const showWebmcp =
    stored?.webmcp !== undefined ||
    caniuseFieldHasPresetData(hostConfigField("appTools.webmcp"), others);
  if (!showMcpApps && !showWebmcp) return null;
  return (
    <section
      data-testid="app-tools-card"
      className="rounded-[10px] border border-border bg-background"
    >
      <div className="border-b border-border px-3.5 py-2.5">
        <div className="text-[12px] font-medium">App-provided tools</div>
        <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
          When off, the model can't call tools your app offers that way.
        </p>
      </div>
      {showMcpApps ? (
        <CapabilitySwitchRow
          label="App tools (MCP Apps)"
          stored={stored?.mcpApps}
          onChange={(on) =>
            onDraftChange((prev) =>
              withAppTools(prev, "mcpApps", on, saved?.mcpApps !== undefined),
            )
          }
        />
      ) : null}
      {showWebmcp ? (
        <CapabilitySwitchRow
          label="App tools (WebMCP)"
          stored={stored?.webmcp}
          onChange={(on) =>
            onDraftChange((prev) =>
              withAppTools(prev, "webmcp", on, saved?.webmcp !== undefined),
            )
          }
        />
      ) : null}
    </section>
  );
}

/**
 * Whether the model can use a web page's own WebMCP tools. Shows under the
 * same rule as {@link AppToolsCard}'s rows.
 */
export function WebmcpCard({
  draft,
  savedDraft,
  onDraftChange,
}: {
  draft: Draft;
  savedDraft?: Draft;
  onDraftChange: DraftChange;
}) {
  const stored = draft.mcpProfile?.webmcp;
  const others = useOtherClients();
  const keepExplicit = useSavedProfile(draft, savedDraft)?.webmcp !== undefined;
  if (
    stored === undefined &&
    !caniuseFieldHasPresetData(hostConfigField("webmcp"), others)
  )
    return null;
  return (
    <section
      data-testid="webmcp-card"
      className="rounded-[10px] border border-border bg-background"
    >
      <div className="border-b border-border px-3.5 py-2.5">
        <div className="text-[12px] font-medium">WebMCP</div>
        <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
          When off, the model can't use the tools a web page registers.
        </p>
      </div>
      <CapabilitySwitchRow
        label="WebMCP"
        stored={stored}
        onChange={(on) =>
          onDraftChange((prev) => withWebmcp(prev, on, keepExplicit))
        }
      />
    </section>
  );
}
