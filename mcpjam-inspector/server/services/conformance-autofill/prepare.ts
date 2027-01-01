import type { Context } from "hono";
import { redactConformanceReportForSharing } from "@mcpjam/sdk";
import { stableStringifyJson } from "@mcpjam/sdk/widget-runtime";
import type { PrepareRequest } from "./request.js";
import {
  planConformanceAutofill,
  type ConformanceAutofillPlan,
} from "../../../shared/conformance-autofill.js";
import {
  AUTOFILL_WARNING,
  type ConformanceAutofillPreview,
} from "../../../shared/conformance-autofill-preview.js";
import type { ConformanceProbes } from "../../../shared/conformance-settings.js";
import { scrubDeliveredSecretsDeep } from "../../../shared/delivered-secret-registry.js";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { readConformanceRunSettings } from "../conformance-run-settings.js";
import { createConvexClient } from "../evals/route-helpers.js";
import { generateInputs, trackCorrections } from "./generation.js";
import { withCatalog, type Catalog, type Target } from "./catalog.js";
import {
  invalid,
  stale,
  type Backend,
  type Draft,
  type Scope,
  type Source,
} from "./backend.js";

export async function readPlan(api: Backend, planId: string) {
  const row = await api.post("review", { planId });
  const draft: Draft = JSON.parse(row.draft);
  if (
    row.projectId !== draft.scope.projectId ||
    row.serverId !== draft.scope.serverId ||
    row.connectionId !== draft.scope.connectionId
  )
    stale();
  return { draft, planId, status: row.status, expiresAt: row.expiresAt };
}

export function preview({
  draft,
  planId,
  status,
  expiresAt,
}: Awaited<ReturnType<typeof readPlan>>): ConformanceAutofillPreview {
  const { scope, serverName, version, checks, probes, selection } = draft;
  return {
    projectId: scope.projectId,
    serverId: scope.serverId,
    connectionId: scope.connectionId,
    serverName,
    version,
    checks,
    probes,
    selection,
    planId,
    status,
    expiresAt,
    warning: AUTOFILL_WARNING,
  };
}
function assertMatch(draft: Draft, catalog: Catalog, scope: Scope) {
  if (
    draft.fingerprint !== catalog.fingerprint ||
    stableStringifyJson(draft.scope) !== stableStringifyJson(scope)
  )
    stale();
}

function safeDraft(value: object): string {
  const data = JSON.stringify(value);
  if (
    data.length > 450_000 ||
    data !==
      JSON.stringify(
        scrubDeliveredSecretsDeep(redactConformanceReportForSharing(value)),
      )
  ) {
    return invalid(
      "Remove sensitive or oversized inputs before using Autofill. Your manual settings are unchanged.",
    );
  }
  return data;
}

export async function prepareInputs(
  c: Context,
  api: Backend,
  request: PrepareRequest,
  source: Source,
  local = false,
) {
  const localEvidence =
    local && !request.previousPlanId
      ? await api.post("context", { projectId: request.projectId })
      : undefined;
  const original = request.previousPlanId
    ? await readPlan(api, request.previousPlanId)
    : undefined;
  if (
    original &&
    (source !== "inspector" ||
      original.draft.source !== source ||
      original.draft.local !== local ||
      original.draft.serverName !== request.serverName ||
      original.status !== "pending")
  )
    stale();
  const suites = request.suites ?? ["protocol", "apps", "tasks", "oauth"];
  const {
    projectId,
    serverId,
    connectionId,
    serverName,
    version,
    eventCheckIds,
  } = request;
  const target: Target = {
    projectId,
    serverId,
    connectionId,
    serverName,
    local,
    version,
    suites,
  };
  return withCatalog(c, api, target, async (catalog, scope, name) => {
    if (original) assertMatch(original.draft, catalog, scope);
    const saved =
      source === "agent" && serverId
        ? await readConformanceRunSettings(createConvexClient(api.token), {
            projectId,
            serverId,
            mode: "saved",
          })
        : undefined;
    const current = {
      // Legacy project defaults have no account binding. Reuse the selection
      // and timing, then source values from this account's private history.
      probes: saved && !scope.connectionId ? saved.probes : request.probes,
      selection: saved?.selection ?? request.selection,
    };
    const base = {
      ...current,
      suites,
      version: catalog.version,
      tools: catalog.tools,
      prompts: catalog.prompts,
      events: catalog.events,
      eventCheckIds,
    };
    let plan: ConformanceAutofillPlan;
    let fixes = original?.draft.corrections ?? [];
    if (original) {
      plan = planConformanceAutofill({ ...base, reviewOnly: true });
      const edits = trackCorrections(original.draft.checks, plan.checks);
      fixes = [
        ...fixes.filter((fix) => !edits.some((e) => e.checkId === fix.checkId)),
        ...edits,
      ];
    } else {
      const evidence = localEvidence ?? (await api.post("context", scope));
      const input = { ...base, ...evidence };
      plan = planConformanceAutofill(input);
      const missing = plan.checks.filter((item) => item.source === "missing");
      if (
        missing.length &&
        (catalog.tools.length ||
          catalog.prompts.length ||
          catalog.events.length)
      ) {
        const generated = await generateInputs(
          api,
          scope,
          catalog,
          missing,
          evidence.history,
        );
        plan = planConformanceAutofill({ ...input, ...generated });
      }
    }
    const draft: Draft = {
      ...plan,
      source,
      local,
      scope,
      serverName: name,
      version: catalog.version,
      suites,
      eventCheckIds,
      fingerprint: catalog.fingerprint,
      runTimeoutSeconds: saved?.runTimeoutSeconds,
      corrections: fixes,
      suggestions: plan.checks.flatMap((check) =>
        check.source === "ai" && check.toolName
          ? [
              {
                checkId: check.checkId,
                toolName: check.toolName,
                arguments: check.arguments ?? {},
                scope: check.scope,
              },
            ]
          : [],
      ),
    };
    const receipt = await api.post("prepare", {
      ...scope,
      draft: safeDraft(draft),
    });
    return preview({ ...receipt, status: "pending", draft });
  });
}

function targetOf(draft: Draft): Target {
  return {
    ...draft.scope,
    serverName: draft.serverName,
    local: draft.local,
    version: draft.version,
    suites: draft.suites,
  };
}

export async function decideInputs(
  c: Context,
  api: Backend,
  local: boolean,
  planId: string,
  approve: boolean,
) {
  if (!approve) return api.post("decide", { planId, approve });
  const { draft, status } = await readPlan(api, planId);
  if (draft.local !== local || status !== "pending") stale();
  return withCatalog(c, api, targetOf(draft), async (catalog, scope) => {
    assertMatch(draft, catalog, scope);
    const result = await api.post("decide", { planId, approve });
    if (draft.source === "inspector") {
      const receipt = await api.post("claim", {
        ...scope,
        planId,
        source: "inspector",
      });
      if (receipt.replayed || receipt.draft !== JSON.stringify(draft)) stale();
    }
    return result;
  });
}

export async function correctInputs(
  c: Context,
  api: Backend,
  local: boolean,
  planId: string,
  probes: ConformanceProbes,
) {
  const { draft } = await readPlan(api, planId);
  if (draft.local !== local || draft.source !== "inspector") stale();
  return withCatalog(c, api, targetOf(draft), async (catalog, scope) => {
    assertMatch(draft, catalog, scope);
    const next = planConformanceAutofill({
      ...catalog,
      suites: draft.suites,
      eventCheckIds: draft.eventCheckIds,
      selection: draft.selection,
      probes,
      reviewOnly: true,
    });
    const corrections = trackCorrections(draft.checks, next.checks);
    safeDraft(corrections);
    const retainedCheckIds = next.checks
      .filter((check) => check.source === "ai")
      .map((check) => check.checkId);
    return api.post("correct", {
      ...scope,
      planId,
      corrections,
      retainedCheckIds,
    });
  });
}

export async function agentPlan(
  c: Context,
  api: Backend,
  projectId: string,
  serverId: string,
  planId: string,
) {
  const row = await readPlan(api, planId);
  const { draft, status } = row;
  if (
    draft.scope.projectId !== projectId ||
    draft.scope.serverId !== serverId ||
    draft.source !== "agent" ||
    draft.local
  )
    stale();
  if (status === "claimed") return { ...draft, claim: async () => stale() };
  if (status !== "approved")
    throw new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      "The user must approve these inputs in Inspector before running the checks.",
    );
  return withCatalog(c, api, targetOf(draft), async (catalog, scope) => {
    assertMatch(draft, catalog, scope);
    // Only consume approval after start checks and rate limits have passed.
    const claim = async () => {
      const receipt = await api.post("claim", {
        ...scope,
        planId,
        source: "agent",
      });
      if (receipt.draft !== JSON.stringify(draft) || receipt.replayed) stale();
    };
    return { ...draft, claim };
  });
}
