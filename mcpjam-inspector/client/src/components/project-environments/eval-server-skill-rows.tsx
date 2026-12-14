import { useMemo, useState, useSyncExternalStore } from "react";
import { useQueries } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { z } from "zod";
import { Server } from "lucide-react";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import { Label } from "@mcpjam/design-system/label";
import { authFetch } from "@/lib/session-token";
import type { ProjectEnvironmentSkillSelection } from "@/hooks/useProjectEnvironments";
import type {
  SkillSelectionAcross,
  SkillSelectionEdit,
} from "./ProjectEnvironmentSkillsPicker";
import { RemoveEverywhere, SkillVersionSelect } from "./skill-row-controls";

export type EvalServerSkillsChoice = {
  value: ProjectEnvironmentSkillSelection | null;
  across: SkillSelectionAcross;
  offerNew: boolean;
  onChange: (edit: SkillSelectionEdit) => void;
};

const candidateSchema = z.object({
  serverId: z.string(),
  uri: z.string(),
  name: z.string(),
  description: z.string(),
});
type Candidate = z.infer<typeof candidateSchema>;
const versionsSchema = z.array(
  z.object({
    versionId: z.string(),
    versionHash: z.string(),
    serverId: z.string(),
    manifest: z.object({
      skillUri: z.string(),
      frontmatter: z.object({
        name: z.string().optional(),
        description: z.string().optional(),
      }),
    }),
  }),
);
type Version = z.infer<typeof versionsSchema>[number];
const versionsQuery = makeFunctionReference<
  "query",
  { projectId: string; selectionId: string },
  Version[]
>("serverSkills:listEvalServerSkillVersions");

async function request<T>(
  action: "eval-list" | "eval-confirm",
  body: { projectId: string; serverId: string; uri?: string },
  schema: z.ZodType<T>,
  signal?: AbortSignal,
): Promise<T> {
  const response = await authFetch(`/api/web/server-skills/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw new Error(`Server skill ${action}: ${response.status}`);
  return schema.parse(await response.json());
}

function catalogSource(projectId: string, serverIds: readonly string[]) {
  let snapshot: { skills: Candidate[]; failed: boolean } | undefined;
  return {
    getSnapshot: () => snapshot,
    subscribe: (notify: () => void) => {
      if (snapshot || !serverIds.length) return () => undefined;
      const controller = new AbortController();
      void Promise.allSettled(
        serverIds.map((serverId) =>
          request(
            "eval-list",
            { projectId, serverId },
            z.object({ skills: candidateSchema.array() }),
            controller.signal,
          ),
        ),
      ).then((results) => {
        if (controller.signal.aborted) return;
        snapshot = {
          skills: results.flatMap((result) =>
            result.status === "fulfilled" ? result.value.skills : [],
          ),
          failed: results.some((result) => result.status === "rejected"),
        };
        notify();
      });
      return () => controller.abort();
    },
  };
}

export function EvalServerSkillRows({
  projectId,
  choice,
  serverIds,
  captured,
  hasHeading,
  disabled,
}: {
  projectId: string;
  choice: EvalServerSkillsChoice;
  serverIds: readonly string[];
  captured: readonly { serverId: string; skillUri?: string }[];
  hasHeading: boolean;
  disabled: boolean;
}) {
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  const [confirmed, setConfirmed] = useState<Record<string, string>>({});
  const groupKey = choice.offerNew
    ? JSON.stringify([...serverIds].sort())
    : "[]";
  const source = useMemo(
    () =>
      catalogSource(projectId, z.array(z.string()).parse(JSON.parse(groupKey))),
    [projectId, groupKey],
  );
  const current = useSyncExternalStore(
    source.subscribe,
    source.getSnapshot,
    source.getSnapshot,
  );
  const selected = [
    ...new Set([
      ...(choice.value?.skillIds ?? []),
      ...choice.across.partialIds,
    ]),
  ];
  const selectionKey = JSON.stringify([...selected].sort());
  const versionQueries = useMemo(
    () =>
      Object.fromEntries(
        z.array(z.string()).parse(JSON.parse(selectionKey)).map((selectionId) => [
          selectionId,
          { query: versionsQuery, args: { projectId, selectionId } },
        ]),
      ),
    [projectId, selectionKey],
  );
  const history = useQueries(versionQueries);
  const versionsOf = (id: string): Version[] | undefined =>
    versionsSchema.safeParse(history[id]).data;
  const candidates = choice.offerNew
    ? (current?.skills.filter((item) => {
        const identity = JSON.stringify([item.serverId, item.uri]);
        return (
          !captured.some(
            (row) =>
              row.serverId === item.serverId && row.skillUri === item.uri,
          ) &&
          !selected.some((id) => {
            const latest = versionsOf(id)?.[0];
            return (
              confirmed[id] === identity ||
              (latest?.serverId === item.serverId &&
                latest.manifest.skillUri === item.uri)
            );
          })
        );
      }) ?? [])
    : [];
  if (!selected.length && !candidates.length && !current?.failed) return null;
  return (
    <>
      {hasHeading ? null : (
        <div className="px-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          From MCP servers
        </div>
      )}
      {selected.map((selectionId) => (
        <SelectedEvalSkill
          key={selectionId}
          selectionId={selectionId}
          choice={choice}
          serverIds={serverIds}
          disabled={disabled}
          versions={versionsOf(selectionId)}
          loading={history[selectionId] === undefined}
        />
      ))}
      {candidates.map((item) => {
        const identity = JSON.stringify([item.serverId, item.uri]);
        return (
          <Label
            key={identity}
            className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent/30"
          >
            <Checkbox
              checked={false}
              aria-label={item.name}
              disabled={
                disabled || !!pending || !choice.across.canAdd(identity)
              }
              onCheckedChange={(checked) => {
                if (!checked) return;
                setPending(identity);
                setError(undefined);
                void request(
                  "eval-confirm",
                  { projectId, serverId: item.serverId, uri: item.uri },
                  z.object({ selectionId: z.string() }),
                )
                  .then(
                    ({ selectionId }) => {
                      setConfirmed((prior) => ({
                        ...prior,
                        [selectionId]: identity,
                      }));
                      choice.onChange({ kind: "add", skillId: selectionId });
                    },
                    () =>
                      setError(
                        "Couldn’t confirm the server skill. Check the server and try again.",
                      ),
                  )
                  .finally(() => setPending(undefined));
              }}
            />
            <Server className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-normal">{item.name}</span>
              <span className="truncate text-[11px] text-muted-foreground">
                {item.description}
              </span>
            </span>
          </Label>
        );
      })}
      {error || current?.failed ? (
        <p className="px-2 text-xs text-muted-foreground" role="status">
          {error ??
            "Couldn’t list every server’s skills. Check the servers and reopen the picker."}
        </p>
      ) : null}
    </>
  );
}

function SelectedEvalSkill({
  selectionId,
  choice,
  serverIds,
  disabled,
  versions,
  loading,
}: {
  selectionId: string;
  choice: EvalServerSkillsChoice;
  serverIds: readonly string[];
  disabled: boolean;
  versions: Version[] | undefined;
  loading: boolean;
}) {
  const latest = versions?.[0];
  const name = latest?.manifest.frontmatter.name ?? "Shared server skill";
  const inGroup = !!latest && serverIds.includes(latest.serverId);
  const checked = choice.value?.skillIds.includes(selectionId) ?? false;
  const pinnedVersionId =
    choice.value?.versionPins?.find((pin) => pin.skillId === selectionId)
      ?.versionId ?? null;
  const remove = () =>
    choice.onChange({ kind: "remove", skillId: selectionId });
  return (
    <Label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent/30">
      <Checkbox
        checked={checked || "indeterminate"}
        aria-label={name}
        disabled={
          disabled ||
          (!checked &&
            (!choice.offerNew ||
              !inGroup ||
              !choice.across.canAdd(selectionId)))
        }
        onCheckedChange={(next) =>
          next === true
            ? choice.onChange({ kind: "add", skillId: selectionId })
            : remove()
        }
      />
      <Server className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-normal">{name}</span>
        {checked ? null : (
          <RemoveEverywhere disabled={disabled} onRemove={remove} />
        )}
      </span>
      {checked ? (
        <SkillVersionSelect
          label={`Version for ${name}`}
          latestLabel="Latest"
          versions={
            versions?.map((version) => ({
              id: version.versionId,
              label: version.versionHash.slice(0, 12),
            })) ?? null
          }
          loading={loading}
          pinnedVersionId={pinnedVersionId}
          disabled={disabled || !choice.offerNew || !inGroup}
          onOpen={() => {}}
          onChange={(versionId) =>
            choice.onChange({ kind: "pin", skillId: selectionId, versionId })
          }
        />
      ) : null}
    </Label>
  );
}
