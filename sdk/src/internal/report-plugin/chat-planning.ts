import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { reportPlanningInputSchema } from "../../platform/report-operations.js";
import type {
  PlatformReport,
  PlatformReportPlanningGoals,
} from "../../platform/report-types.js";
import type { PlatformApiClient } from "../../platform/client.js";
import { readOnly, reportResult } from "../report-plugin.js";
import { readReport, reportId, reportRef } from "./read.js";
import type { ReportClientResolver } from "./research.js";

const ids = z.array(reportId).max(100);
const draft =
  reportPlanningInputSchema.options[1].shape.goals.options[0].shape.drafts.unwrap()
    .element;
const feature =
  reportPlanningInputSchema.options[0].shape.inventory.shape.features.element;
export const planEdits = z.union([
  z.strictObject({
    removeFeatureIds: ids.optional(),
    upsertFeatures: z.array(feature).max(100).optional(),
  }),
  z.strictObject({
    removePersonaIds: ids.optional(),
    removeGoalIds: ids.optional(),
    removeDraftIds: ids.optional(),
    upsertDrafts: z.array(draft).max(50).optional(),
  }),
]);
function effective(r: PlatformReport): PlatformReportPlanningGoals {
  return r.planning?.step === "goals_review"
    ? r.planning.goals
    : {
        personaIds: r.proposals?.personas.map((x) => x.personaId) ?? [],
        goalIds: r.proposals?.goals.map((x) => x.goalId) ?? [],
        drafts: r.proposals?.drafts ?? [],
        hostIds: [],
        sessionsPerGoal: 1,
      };
}
export async function applyPlanEdits(
  c: PlatformApiClient,
  ref: {
    projectId: string;
    reportId: string;
    step: "inventory_review" | "goals_review";
    expectedPlanningRevision: number;
  },
  edits: z.infer<typeof planEdits>
) {
  const r = await readReport(c, ref);
  if (
    r.step !== ref.step ||
    (r.planningRevision ?? 0) !== ref.expectedPlanningRevision
  )
    throw new Error(
      "The plan changed. Read the latest planning revision and try again."
    );
  if (!Object.values(edits).some((items) => items.length))
    throw new Error("Name at least one persona, goal or draft to change.");
  if ("removeFeatureIds" in edits || "upsertFeatures" in edits) {
    if (ref.step !== "inventory_review")
      throw new Error("Save feature edits at the inventory checkpoint.");
    const original =
      r.planning?.step === "inventory_review"
        ? r.planning.inventory.features
        : (r.inventory?.features ?? []).map((f) => ({
            id: f.id,
            name: f.name,
            surface: f.surface,
            description: f.description ?? undefined,
            sources: f.sources.map((s) => ({
              url: s.url,
              title: s.title ?? undefined,
              sourceId: s.sourceId ?? undefined,
            })),
          }));
    const changed = edits.upsertFeatures ?? [],
      removed = new Set([
        ...(edits.removeFeatureIds ?? []),
        ...changed.map((f) => f.id).filter(Boolean),
      ]);
    return reportPlanningInputSchema.parse({
      inventory: {
        features: [
          ...original.filter((f) => !f.id || !removed.has(f.id)),
          ...changed,
        ],
      },
    });
  }
  if (
    ref.step !== "goals_review" ||
    !(
      "removePersonaIds" in edits ||
      "removeGoalIds" in edits ||
      "removeDraftIds" in edits ||
      "upsertDrafts" in edits
    )
  )
    throw new Error("Save persona and goal edits at the goals checkpoint.");
  const prev = effective(r),
    removed = new Set(edits.removePersonaIds);
  const goals = removed.size
    ? (await c.listGoals({ projectId: ref.projectId })).items
    : [];
  const omitGoals = new Set([
    ...(edits.removeGoalIds ?? []),
    ...goals
      .filter((g) => g.projectId === ref.projectId && removed.has(g.personaId))
      .map((g) => g.id),
  ]);
  const drafts = new Map(
    prev.drafts
      ?.filter(
        (d) =>
          !edits.removeDraftIds?.includes(d.draftId) &&
          !("personaId" in d.persona && removed.has(d.persona.personaId))
      )
      .map((d) => [d.draftId, d])
  );
  for (const d of edits.upsertDrafts ?? []) drafts.set(d.draftId, d);
  return reportPlanningInputSchema.parse({
    goals: {
      ...prev,
      personaIds: prev.personaIds.filter((id) => !removed.has(id)),
      goalIds: prev.goalIds.filter((id) => !omitGoals.has(id)),
      drafts: [...drafts.values()],
    },
  });
}
export function registerChatPlanning(
  server: McpServer,
  resolve: ReportClientResolver
) {
  server.registerTool(
    "get_report_plan",
    {
      title: "Read the reviewed planning scope",
      description:
        "Page through the current inventory, named personas, goals and proposed drafts before saving edits. No full report or private run evidence is returned.",
      inputSchema: reportRef.omit({ version: true }).extend({
        offset: z.int().min(0).default(0),
        limit: z.int().min(1).max(20).default(12),
      }),
      annotations: readOnly,
    },
    async ({ offset, limit, ...ref }) => {
      const c = await resolve(),
        r = await readReport(c, ref);
      if (r.step !== "inventory_review" && r.step !== "goals_review")
        throw new Error("Open a report waiting for inventory or goal review.");
      const features =
        r.planning?.step === "inventory_review"
          ? r.planning.inventory.features
          : (r.inventory?.features ?? []);
      const rows: Record<string, unknown>[] = features.map((f) => ({
        kind: "feature",
        id: f.id,
        name: f.name,
        surface: f.surface,
        description: f.description?.slice(0, 500),
        sources: f.sources.slice(0, 8).map((s) => s.url),
      }));
      let runSettings;
      if (r.step === "goals_review") {
        const plan = effective(r);
        const [people, goals] = await Promise.all([
          c.listPersonas(ref),
          c.listGoals(ref),
        ]);
        for (const p of people.items.filter(
          (p) => p.projectId === ref.projectId && plan.personaIds.includes(p.id)
        ))
          rows.push({
            kind: "persona",
            id: p.id,
            name: p.name,
            role: p.role.slice(0, 500),
          });
        for (const g of goals.items.filter(
          (g) => g.projectId === ref.projectId && plan.goalIds.includes(g.id)
        ))
          rows.push({
            kind: "goal",
            id: g.id,
            personaId: g.personaId,
            name: g.name,
            goal: g.goal.slice(0, 1200),
            featureIds:
              r.proposals?.goals.find((x) => x.goalId === g.id)?.featureIds ??
              [],
          });
        for (const d of plan.drafts ?? [])
          rows.push({
            kind: "draft",
            id: d.draftId,
            persona: d.persona,
            goal: d.goal,
            featureIds: d.featureIds,
            noMcpTool: d.noMcpTool ?? false,
          });
        runSettings = {
          hostIds: plan.hostIds,
          environmentIds: plan.environmentIds,
          sessionsPerGoal: plan.sessionsPerGoal,
          judgeModel: plan.judgeModel,
        };
      }
      const data = {
        ...ref,
        step: r.step,
        planningRevision: r.planningRevision ?? 0,
        items: rows.slice(offset, offset + limit),
        nextOffset: rows.length > offset + limit ? offset + limit : null,
        runSettings,
      };
      return reportResult(data, JSON.stringify(data));
    }
  );
}
