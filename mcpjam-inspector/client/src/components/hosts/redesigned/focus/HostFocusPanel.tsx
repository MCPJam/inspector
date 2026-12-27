import { X } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { getScenarioHostLogo } from "@/lib/scenario-client-style";
import { cn } from "@/lib/utils";
import type { HostConfigInputV2 } from "@/lib/client-config-v2";
import type {
  HostAttentionIssue,
  HostFocusTabId,
  SandboxConfigSubKey,
} from "../types";
import { fieldsWithIssues } from "./useHostDraftValidation";
import { AppearanceTab } from "./AppearanceTab";
import { BehaviorTab } from "./BehaviorTab";
import { ToolsTab } from "./ToolsTab";
import { BrowserTab } from "./BrowserTab";
import { ComputerTab } from "./ComputerTab";
import { ProtocolTab } from "./ProtocolTab";
import { AppsExtensionTab } from "./AppsExtensionTab";
import { HOSTED_MODE } from "@/lib/config";
import { ClientEventsTab } from "./ClientEventsTab";
import { HostFocusTabBar } from "./HostFocusTabBar";
import {
  activeHostFocusTab,
  useVisibleHostFocusTabs,
} from "./host-focus-tab-defs";
import { HostIdentityRow } from "./HostIdentityRow";
import { UpdateHostToLatestButton } from "./UpdateHostToLatestButton";
import { HostVerifiedAtStamp } from "./HostVerifiedAtStamp";
import {
  hostFocusShellHeaderRowClass,
  hostFocusShellRootClass,
  hostFocusShellScrollClass,
} from "./host-focus-shell";

interface HostFocusPanelProps {
  projectId?: string;
  /**
   * Stable host identifier. Used as a React key on the JSON-native tabs so
   * they hard-remount when the user switches hosts — otherwise the
   * mount-time-only content buffer in those tabs goes stale.
   */
  hostId: string;
  tab: HostFocusTabId;
  onTabChange: (next: HostFocusTabId) => void;
  /**
   * Sandbox-config subKey to focus inside the Apps tab when opened from a
   * sandbox-cfg matrix click. Currently threaded through but ignored by
   * the editor (no programmatic JSON key-focus API yet); see
   * `AppsExtensionTab` focusSubKey TODO.
   */
  focusSubKey?: SandboxConfigSubKey;
  hostDisplayName: string;
  onHostDisplayNameChange: (value: string) => void;
  draft: HostConfigInputV2;
  savedDraft?: HostConfigInputV2;
  onDraftChange: (
    updater: (prev: HostConfigInputV2) => HostConfigInputV2,
  ) => void;
  onSaveLatest: (name: string, draft: HostConfigInputV2) => Promise<boolean>;
  hostLoaded: boolean;
  saveInFlight: boolean;
  readOnly: boolean;
  attention: ReadonlyArray<HostAttentionIssue>;
  onClose: () => void;
  // `availableServers`, `onAddServer`, and `initialSelectedServerId`
  // were dropped when the per-host Servers tab moved to Project
  // Settings → Servers (project-scoped server config rollout). Server
  // selection is no longer a per-host concern; canvas-level "Add
  // server" is wired separately on the parent.
}

export function HostFocusPanel({
  projectId,
  hostId,
  tab,
  onTabChange,
  focusSubKey,
  hostDisplayName,
  onHostDisplayNameChange,
  draft,
  savedDraft,
  onDraftChange,
  onSaveLatest,
  hostLoaded,
  saveInFlight,
  readOnly,
  attention,
  onClose,
}: HostFocusPanelProps) {
  // Host-name validation was retagged from "general" → "behavior" when
  // the General tab was removed (see useHostDraftValidation.ts). The
  // identity-row indicator follows the new tag so the input still lights
  // up red when empty.
  const behaviorIssues = fieldsWithIssues(attention, "behavior");
  const logoSrc = getScenarioHostLogo(draft.hostStyle, draft.chatUiOverride);

  // Tools is GA; Computer is flag-gated (or shown when already attached).
  const visibleTabs = useVisibleHostFocusTabs(draft);
  // Guard against a tab being hidden out from under the user (e.g. detach +
  // flag off while on Computer) — render the clamped tab everywhere.
  const activeTab = activeHostFocusTab(tab, visibleTabs);

  return (
    <div className={hostFocusShellRootClass} aria-busy={saveInFlight}>
      <div className="contents" inert={saveInFlight || undefined}>
        <HostIdentityRow
          className={cn(hostFocusShellHeaderRowClass, "py-2")}
          hostDisplayName={hostDisplayName}
          onHostDisplayNameChange={onHostDisplayNameChange}
          hasNameIssue={behaviorIssues.has("hostDisplayName")}
          logoSrc={logoSrc}
          readOnly={readOnly}
          action={
            // The stamp sits left of the button on purpose: it says how old the
            // profile is, the button is what fixes that. No wrapper here —
            // `HostIdentityRow` lays the action out so it can restyle the group
            // when it wraps to its own line.
            <>
              <HostVerifiedAtStamp hostStyle={draft.hostStyle} />
              {!readOnly && (
                <UpdateHostToLatestButton
                  hostId={hostId}
                  draft={draft}
                  savedDraft={savedDraft}
                  hostDisplayName={hostDisplayName}
                  onDraftChange={onDraftChange}
                  onSaveLatest={onSaveLatest}
                  hostLoaded={hostLoaded}
                  saveInFlight={saveInFlight}
                />
              )}
            </>
          }
        />
      </div>
      <header
        className={cn(
          hostFocusShellHeaderRowClass,
          "items-stretch gap-2 py-1 sm:items-center",
        )}
      >
        <div className="contents" inert={saveInFlight || undefined}>
          <HostFocusTabBar
            tab={activeTab}
            onTabChange={onTabChange}
            tabs={visibleTabs}
          />
        </div>
        <Button
          size="icon"
          variant="ghost"
          className="size-8 shrink-0 self-center text-muted-foreground motion-safe:transition-transform motion-safe:duration-150 motion-safe:active:scale-95 hover:text-foreground"
          onClick={onClose}
          aria-label="Close panel"
          title="Close"
        >
          <X className="size-3.5" />
        </Button>
      </header>

      <div
        className={hostFocusShellScrollClass}
        inert={saveInFlight || undefined}
      >
        {activeTab === "behavior" ? (
          <BehaviorTab
            readOnly={readOnly}
            draft={draft}
            onDraftChange={onDraftChange}
            attention={attention}
          />
        ) : null}
        {activeTab === "tools" ? (
          <ToolsTab
            readOnly={readOnly}
            projectId={projectId}
            draft={draft}
            onDraftChange={onDraftChange}
          />
        ) : null}
        {activeTab === "browser" ? (
          <BrowserTab
            savedDraft={savedDraft}
            readOnly={readOnly}
            showPersonalSettings
            projectId={projectId}
            hostId={hostId}
            draft={draft}
            onDraftChange={onDraftChange}
          />
        ) : null}
        {activeTab === "computer" ? (
          <ComputerTab
            readOnly={readOnly}
            projectId={projectId}
            draft={draft}
            onDraftChange={onDraftChange}
          />
        ) : null}
        {activeTab === "appearance" ? (
          <fieldset disabled={readOnly} className="contents">
            <AppearanceTab draft={draft} onDraftChange={onDraftChange} />
          </fieldset>
        ) : null}
        {activeTab === "protocol" ? (
          <ProtocolTab
            readOnly={readOnly}
            key={hostId}
            draft={draft}
            onDraftChange={onDraftChange}
            attention={attention}
          />
        ) : null}
        {activeTab === "events" ? (
          <ClientEventsTab
            readOnly={readOnly}
            key={hostId}
            draft={draft}
            onDraftChange={onDraftChange}
            hosted={HOSTED_MODE}
          />
        ) : null}
        {activeTab === "apps" ? (
          <AppsExtensionTab
            savedDraft={savedDraft}
            readOnly={readOnly}
            key={hostId}
            draft={draft}
            onDraftChange={onDraftChange}
            attention={attention}
            focusSubKey={focusSubKey}
          />
        ) : null}
        {/* Servers tab moved to Project Settings → Servers. Persisted
            UI state may still set `tab === "servers"` for legacy
            sessions; we render nothing and the tab bar (which no
            longer surfaces a "servers" entry) will route the user
            elsewhere on next interaction. */}
      </div>
    </div>
  );
}
