import { createHash } from "node:crypto";
import { stableStringifyJson } from "@mcpjam/sdk/widget-runtime";
import { z } from "zod";
import type { ExperimentLaunch } from "../../services/evals/recorder.js";
import { ErrorCode, WebRouteError } from "../web/errors.js";

const id = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const pin = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("preview"),
    serverId: id,
    catalogHash: z.string().regex(/^[a-f0-9]{64}$/),
    buildId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:+-]{0,127}$/),
  }),
  z.strictObject({
    kind: z.literal("mock"),
    serverId: id,
    mockVersion: z.number().int().positive(),
  }),
]);

export const roundPair = z.strictObject({
  planHash: z.string().min(1),
  control: pin,
  candidate: pin,
  controlRunId: id.optional(),
});

function refuse(): never {
  throw new WebRouteError(
    409,
    ErrorCode.FEATURE_NOT_SUPPORTED,
    "Check the registered target, build and read-only tools before retrying this Experiment.",
  );
}

export function resolveRoundTarget(request: ExperimentLaunch) {
  const { pair, kind, mockServerId, mockVersion } = request;
  const active = kind === "baseline" ? pair?.control : pair?.candidate;
  if (
    pair &&
    (pair.control.kind !== pair.candidate.kind ||
      (kind === "change") !== Boolean(pair.controlRunId) ||
      active?.serverId !== mockServerId)
  )
    refuse();
  if (active?.kind === "preview") {
    if (
      mockVersion !== 0 ||
      request.liveSkillsEnabled ||
      request.removals.length ||
      pair?.control.kind !== "preview" ||
      pair.candidate.kind !== "preview" ||
      pair.control.serverId === pair.candidate.serverId ||
      pair.control.buildId === pair.candidate.buildId
    )
      refuse();
    return {
      serverId: active.serverId,
      buildId: active.buildId,
      catalogHash: active.catalogHash,
    };
  }
  if (mockVersion < 1 || (active && active.mockVersion !== mockVersion))
    refuse();
  return { serverId: mockServerId, mockPin: { mockServerId, mockVersion } };
}

type Catalog = {
  tools: {
    name: string;
    annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  }[];
  nextCursor?: string;
};

export interface TargetManager {
  getInitializationInfo(
    id: string,
  ): { serverVersion?: { version: string } } | undefined;
  listTools(
    id: string,
    params: undefined,
    options: { cacheMode: "refresh" },
  ): Promise<Catalog>;
  restrictToolCalls(
    guard: (
      serverId: string,
      toolName: string,
      version: string | undefined,
      catalog: Catalog,
    ) => void,
  ): void;
}

export function previewCatalogHash(tools: Catalog["tools"]) {
  return createHash("sha256").update(stableStringifyJson(tools)).digest("hex");
}

export async function verifyRoundTarget(
  request: ExperimentLaunch,
  manager: TargetManager,
) {
  const { serverId, buildId, catalogHash } = resolveRoundTarget(request);
  if (!buildId) return;
  if (!catalogHash) refuse();
  return verifyPreview({ serverId, buildId, catalogHash }, manager);
}

export async function verifyPreview(
  {
    serverId,
    buildId,
    catalogHash,
  }: { serverId: string; buildId: string; catalogHash: string },
  manager: TargetManager,
) {
  function verify(
    id: string,
    version: string | undefined,
    { tools, nextCursor }: Catalog,
  ) {
    const names = new Set(tools.map((tool) => tool.name));
    if (
      id !== serverId ||
      version !== buildId ||
      nextCursor !== undefined ||
      !tools.length ||
      names.size !== tools.length ||
      names.has("") ||
      tools.some(
        ({ annotations }) =>
          annotations?.readOnlyHint !== true ||
          annotations.destructiveHint === true,
      ) ||
      previewCatalogHash(tools) !== catalogHash
    )
      refuse();
    return names;
  }
  const catalog = await manager.listTools(serverId, undefined, {
    cacheMode: "refresh",
  });
  verify(
    serverId,
    manager.getInitializationInfo(serverId)?.serverVersion?.version,
    catalog,
  );
  manager.restrictToolCalls((id, name, version, current) => {
    if (!verify(id, version, current).has(name)) refuse();
  });
  return buildId;
}
