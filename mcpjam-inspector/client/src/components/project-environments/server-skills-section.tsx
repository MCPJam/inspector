/**
 * The "From MCP servers" section of the environment skills picker: captured
 * MCP-server skills (SEP-2640), each with the server it came from and a
 * version control, like a Library row.
 *
 * An environment accepts a server skill only while its server group holds
 * that skill's server (the backend checks again on every write), so the
 * section offers skills from the servers every environment's group holds.
 * A skill some environment already selects is listed either way, so it can
 * be removed, and so is one the project no longer holds: deleting a server
 * deletes its captured skills but not the environments' picks of them.
 */
import { useState } from "react";
import { Server } from "lucide-react";
import { useConvexAuth } from "convex/react";
import { Badge } from "@mcpjam/design-system/badge";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import { Label } from "@mcpjam/design-system/label";
import type { ProjectEnvironmentServerSkillSelection } from "@/hooks/useProjectEnvironments";
import {
  useProjectServerSkills,
  useServerSkillVersions,
  type ProjectServerSkill,
} from "@/hooks/use-server-skills";
import { useProjectServerAttachments } from "@/hooks/useViews";
import { cn } from "@/lib/utils";
import type {
  SkillSelectionAcross,
  SkillSelectionEdit,
} from "./ProjectEnvironmentSkillsPicker";
import { RemoveEverywhere, SkillVersionSelect } from "./skill-row-controls";
import { EvalServerSkillRows, type EvalServerSkillsChoice } from "./eval-server-skill-rows";

/** What a picker that offers server skills needs from its caller. */
export type ServerSkillsChoice = {
  /** Server skills every environment selects, at the version they share. */
  value: ProjectEnvironmentServerSkillSelection | null;
  across: SkillSelectionAcross;
  /** The edit's `skillId` is the server skill's id. */
  onChange: (edit: SkillSelectionEdit) => void;
  /** Each environment's server group. */
  serverAttachmentIds: readonly (string | null)[];
  /**
   * Bare server selected before its solo server group is created on submit.
   * Treated as the server held by every environment whose attachment is null.
   */
  pendingServerId?: string | null;
  evalSkills?: EvalServerSkillsChoice;
};

/** The servers every group holds; `null` while the groups load. */
function useServersInEveryGroup(
  projectId: string,
  groups: readonly (string | null)[],
  pendingServerId?: string | null,
): ReadonlySet<string> | null {
  const { isAuthenticated } = useConvexAuth();
  const { serverAttachments, isLoading } = useProjectServerAttachments({
    isAuthenticated,
    projectId,
  });
  if (isLoading) return null;
  const [first, ...others] = groups.map((id) => {
    if (id) {
      return new Set(
        serverAttachments.find((row) => row._id === id)?.serverIds,
      );
    }
    return new Set(pendingServerId ? [pendingServerId] : []);
  });
  return new Set(
    [...(first ?? [])].filter((serverId) =>
      others.every((servers) => servers.has(serverId)),
    ),
  );
}

/**
 * Why an environment can't select this skill, or `null` when it can. The
 * `unpinnable` flag describes the latest capture, so an exact pin, which the
 * backend judges by the capture it names, isn't blocked by it.
 */
function blockedReason(
  skill: ProjectServerSkill,
  inEveryGroup: boolean,
  pinned: boolean,
  checked: boolean,
): string | null {
  const latest = pinned ? undefined : skill.unpinnable;
  // Only a selected skill has a version menu to pick an older version from.
  const older = checked ? ", or pick an older version" : "";
  if (latest?.reason === "no_resources") {
    return `Its server lists no files for this skill, so MCPJam can’t verify it. Update the server to list them${checked ? ", or pick an older version that does" : ""}.`;
  }
  if (latest?.reason === "files_over_cap") {
    return `This skill has more files than MCPJam captures, so runs can’t use it. Remove some files on the server${older}.`;
  }
  if (latest) {
    return `Runs can’t use the latest version of this skill. Open it in the Skills tab to see why${older}.`;
  }
  if (!inEveryGroup) {
    return "Its server isn’t in every client’s server group. Add the server to the group to use this skill.";
  }
  return null;
}

export function ServerSkillsSection({
  projectId,
  choice,
  disabled,
}: {
  projectId: string;
  choice: ServerSkillsChoice;
  disabled: boolean;
}) {
  const skills = useProjectServerSkills(projectId);
  const served = useServersInEveryGroup(
    projectId,
    choice.serverAttachmentIds,
    choice.pendingServerId,
  );
  if (!skills || !served) return null;
  const selectedIds = new Set(choice.value?.serverSkillIds ?? []);
  const pins = new Map(
    (choice.value?.versionPins ?? []).map((pin) => [
      pin.serverSkillId,
      pin.versionId,
    ]),
  );
  const rows = skills.filter(
    (skill) =>
      served.has(skill.serverId) ||
      selectedIds.has(skill.id) ||
      choice.across.partialIds.has(skill.id),
  );
  const known = new Set(skills.map((skill) => skill.id));
  const unavailable = [...selectedIds, ...choice.across.partialIds].filter(
    (id) => !known.has(id),
  );
  if (!rows.length && !unavailable.length && !choice.evalSkills) return null;
  return (
    <>
      {rows.length || unavailable.length ? <div className="px-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        From MCP servers
      </div> : null}
      {choice.evalSkills ? (
        <EvalServerSkillRows projectId={projectId} choice={choice.evalSkills}
          serverIds={[...served]} captured={rows.filter((row) => !row.unpinnable)}
          hasHeading={rows.length > 0 || unavailable.length > 0}
          disabled={disabled} />
      ) : null}
      {rows.map((skill) => {
        const checked = selectedIds.has(skill.id);
        const partial = !checked && choice.across.partialIds.has(skill.id);
        const inGroup = served.has(skill.serverId);
        const pinnedVersionId = pins.get(skill.id) ?? null;
        const reason = blockedReason(
          skill,
          inGroup,
          pinnedVersionId !== null,
          checked,
        );
        const capBlocked = !checked && !choice.across.canAdd(skill.id);
        // Partly on but can't be turned on: only its own button removes it.
        const removeOnly = partial && (reason !== null || capBlocked);
        const rowDisabled =
          disabled ||
          (!removeOnly && (capBlocked || (reason !== null && !checked)));
        const remove = () =>
          choice.onChange({ kind: "remove", skillId: skill.id });
        return (
          <Label
            key={skill.id}
            className={cn(
              "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent/30",
              rowDisabled &&
                "cursor-not-allowed opacity-60 hover:bg-transparent",
            )}
          >
            <Checkbox
              checked={partial ? "indeterminate" : checked}
              onCheckedChange={(next) =>
                next === true
                  ? choice.onChange({ kind: "add", skillId: skill.id })
                  : remove()
              }
              disabled={rowDisabled || removeOnly}
              aria-label={skill.ref}
            />
            <Server className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-col">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-normal">{skill.name}</span>
                <Badge
                  variant="secondary"
                  className="px-1.5 py-0 text-[10px] font-normal"
                >
                  {skill.serverSlug}
                </Badge>
              </span>
              {reason ? (
                <span className="text-[11px] leading-snug text-muted-foreground">
                  {reason}
                </span>
              ) : skill.description ? (
                <span className="truncate text-[11px] text-muted-foreground">
                  {skill.description}
                </span>
              ) : null}
              {removeOnly ? (
                <RemoveEverywhere disabled={disabled} onRemove={remove} />
              ) : null}
            </span>
            {checked ? (
              <ServerSkillVersionControl
                skill={skill}
                pinnedVersionId={pinnedVersionId}
                // A server outside the group is refused at any version, so
                // removing the skill is the only repair. An unusable latest
                // capture leaves the older ones to pick.
                disabled={disabled || !inGroup}
                onChange={(versionId) =>
                  choice.onChange({ kind: "pin", skillId: skill.id, versionId })
                }
              />
            ) : null}
          </Label>
        );
      })}
      {unavailable.map((id) => {
        const everywhere = selectedIds.has(id);
        const remove = () => choice.onChange({ kind: "remove", skillId: id });
        return (
          <Label
            key={id}
            className={cn(
              "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent/30",
              disabled && "cursor-not-allowed opacity-60 hover:bg-transparent",
            )}
          >
            {/* No name to show: the row exists so the pick can be removed. */}
            <Checkbox
              checked={everywhere ? true : "indeterminate"}
              onCheckedChange={remove}
              disabled={disabled || !everywhere}
              aria-label={`Unavailable skill ${id}. Remove it.`}
            />
            <Server className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-normal text-muted-foreground">
                Unavailable skill
                <span className="ml-1 font-mono text-[10px]">
                  {id.slice(0, 8)}
                </span>
              </span>
              <span className="truncate text-[11px] text-muted-foreground">
                No longer in this project. Remove it to save.
              </span>
              {everywhere ? null : (
                <RemoveEverywhere disabled={disabled} onRemove={remove} />
              )}
            </span>
          </Label>
        );
      })}
    </>
  );
}

function ServerSkillVersionControl({
  skill,
  pinnedVersionId,
  disabled,
  onChange,
}: {
  skill: ProjectServerSkill;
  pinnedVersionId: string | null;
  disabled: boolean;
  onChange: (versionId: string | null) => void;
}) {
  const [opened, setOpened] = useState(false);
  // A pin reads its history at once, so the menu names its version.
  const versions = useServerSkillVersions(
    skill.id,
    opened || pinnedVersionId !== null,
  );
  return (
    <SkillVersionSelect
      label={`Version for ${skill.name} from ${skill.serverSlug}`}
      latestLabel={`Latest (v${skill.versionNumber})`}
      latestDisabled={skill.unpinnable !== undefined}
      versions={
        versions?.map((version) => {
          // The backend refuses a pin to a capture that lists no files.
          const noFiles = version.fileCount === 0;
          const notes = [
            version.id === skill.versionId ? "current" : null,
            noFiles ? "no files listed" : null,
          ].filter(Boolean);
          return {
            id: version.id,
            label: `v${version.versionNumber}${
              notes.length ? ` (${notes.join(", ")})` : ""
            }`,
            disabled: noFiles,
          };
        }) ?? null
      }
      loading={opened && versions === undefined}
      pinnedVersionId={pinnedVersionId}
      disabled={disabled}
      onOpen={() => setOpened(true)}
      onChange={onChange}
    />
  );
}
