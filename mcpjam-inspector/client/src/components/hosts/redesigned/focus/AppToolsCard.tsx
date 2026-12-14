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
import { useCatalogFieldHasData } from "./use-catalog-field-has-data";

type Draft = HostConfigInputV2;
type DraftChange = (updater: (prev: Draft) => Draft) => void;
type AppToolsKey = "mcpApps" | "webmcp";

/**
 * Write one leaf of `mcpProfile.apps.appTools`. Absent means on, so only
 * `false` is stored, unless the client already recorded a measured `true`.
 * Collapses back to absence so switching off and on mints no new config row.
 */
export function withAppTools(prev: Draft, key: AppToolsKey, on: boolean): Draft {
  const base: HostConfigMcpProfileV1 = prev.mcpProfile ?? { profileVersion: 1 };
  const apps = { ...(base.apps ?? {}) };
  const appTools = { ...(apps.appTools ?? {}) };
  if (!on) appTools[key] = false;
  else if (appTools[key] !== true) delete appTools[key];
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

/** Write `mcpProfile.webmcp` with the same absent-means-on rule. */
export function withWebmcp(prev: Draft, on: boolean): Draft {
  const base: HostConfigMcpProfileV1 = prev.mcpProfile ?? { profileVersion: 1 };
  const updated: HostConfigMcpProfileV1 = { ...base };
  if (!on) updated.webmcp = false;
  else if (updated.webmcp !== true) delete updated.webmcp;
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
      {stored === undefined ? (
        <Tooltip>
          <TooltipTrigger asChild>{toggle}</TooltipTrigger>
          <TooltipContent
            variant="muted"
            side="top"
            sideOffset={4}
            className="max-w-[260px] leading-snug"
          >
            Not yet tested on this client. On by default.
          </TooltipContent>
        </Tooltip>
      ) : (
        toggle
      )}
    </div>
  );
}

/**
 * Whether the model can call tools an MCP App's view offers. Each row shows
 * only once a client other than MCPJam has been measured for it.
 */
export function AppToolsCard({
  draft,
  onDraftChange,
}: {
  draft: Draft;
  onDraftChange: DraftChange;
}) {
  const showMcpApps = useCatalogFieldHasData("appTools.mcpApps");
  const showWebmcp = useCatalogFieldHasData("appTools.webmcp");
  if (!showMcpApps && !showWebmcp) return null;
  const stored = draft.mcpProfile?.apps?.appTools;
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
            onDraftChange((prev) => withAppTools(prev, "mcpApps", on))
          }
        />
      ) : null}
      {showWebmcp ? (
        <CapabilitySwitchRow
          label="App tools (WebMCP)"
          stored={stored?.webmcp}
          onChange={(on) =>
            onDraftChange((prev) => withAppTools(prev, "webmcp", on))
          }
        />
      ) : null}
    </section>
  );
}

/**
 * Whether the model can use a web page's own WebMCP tools. Shows only once a
 * client other than MCPJam has been measured for it.
 */
export function WebmcpCard({
  draft,
  onDraftChange,
}: {
  draft: Draft;
  onDraftChange: DraftChange;
}) {
  const show = useCatalogFieldHasData("webmcp");
  if (!show) return null;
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
        stored={draft.mcpProfile?.webmcp}
        onChange={(on) => onDraftChange((prev) => withWebmcp(prev, on))}
      />
    </section>
  );
}
