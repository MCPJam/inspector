import type { HostConfigInputV2 } from "@/lib/client-config-v2";
import { FocusBlock } from "./primitives";
import { useBuiltInToolCatalog } from "@/hooks/useBuiltInToolCatalog";
import { BuiltInToolCheckboxList } from "@/components/client-config/BuiltInToolCheckboxList";
import { visibleBuiltInToolCatalog } from "@/lib/host-config-computer";
import {
  useComputersEnabled,
  useBrowserEnabled,
} from "@/hooks/useComputersEnabled";
import { useBuiltInToolNotes } from "@/hooks/use-built-in-tool-notes";

interface ToolsTabProps {
  projectId?: string;
  draft: HostConfigInputV2;
  onDraftChange: (
    updater: (prev: HostConfigInputV2) => HostConfigInputV2,
  ) => void;
  /** Disable every control (read-only editor surfaces). */
  readOnly?: boolean;
}

/**
 * Host-managed built-in tools (Web Search, Bash, …) as a dedicated focus
 * tab. Previously lived inline in BehaviorTab; promoted to its own tab so
 * the canvas "Built-in tools" island can deep-link straight to it.
 *
 * The personal-computer attach/detach toggle that gates computer-backed
 * tools lives in the sibling ComputerTab — this tab only edits the tool
 * selection. A computer-backed row (e.g. `bash`) renders blocked here until
 * the computer is attached over there (BuiltInToolCheckboxList copy points
 * to the Computer tab).
 */
export function ToolsTab({
  projectId,
  draft,
  onDraftChange,
  readOnly = false,
}: ToolsTabProps) {
  const builtInToolCatalog = useBuiltInToolCatalog();
  const builtInToolNotes = useBuiltInToolNotes(projectId);
  const computersEnabled = useComputersEnabled();
  const browsersEnabled = useBrowserEnabled();
  // Render only the rows this user may see: with `computers-enabled` off,
  // computer-backed rows (e.g. an enabled `bash`) stay hidden — except an
  // already-selected id, which must remain visible to stay removable.
  const visibleBuiltInTools = visibleBuiltInToolCatalog(builtInToolCatalog, {
    computersEnabled,
    browsersEnabled,
    selectedIds: draft.builtInToolIds,
  });

  const update = (patch: Partial<HostConfigInputV2>) =>
    onDraftChange((prev) => ({ ...prev, ...patch }));

  return (
    <div className="flex flex-col gap-4">
      <FocusBlock
        title="System tools"
        subtitle="First-party capabilities beyond MCP servers."
      >
        <BuiltInToolCheckboxList
          variant="minimal"
          selected={draft.builtInToolIds}
          available={(visibleBuiltInTools ?? []).filter((tool) => tool.id !== "browser")}
          computerAttached={draft.computer !== undefined}
          computerAttachHint="attach it in the Computer tab"
          readOnly={readOnly}
          notes={builtInToolNotes}
          onChange={(builtInToolIds) => update({ builtInToolIds })}
        />
      </FocusBlock>
    </div>
  );
}
