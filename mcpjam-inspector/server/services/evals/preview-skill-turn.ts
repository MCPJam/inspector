import type { ConnectionsByServerId, MCPClientManager } from "@mcpjam/sdk";
import { canonicalDigest } from "@mcpjam/sdk/contract";
import {
  benchmarkScopeFromEvidence,
  benchmarkSkillConnection,
  BenchmarkSkillRefusal,
  type BenchmarkSkillAccess,
  type BenchmarkSkillScope,
} from "./benchmark-skill-scope.js";
import {
  assignServerSlugs,
  assignSkillRefs,
  fullManifestDigest,
} from "../../../shared/server-skill-refs.js";
import {
  listServerSkillCatalog,
  serverSkillsActive,
  type ServerSkillListing,
} from "../../utils/server-skills.js";
import { LIVE_SERVER_SKILLS_DEADLINE_MS } from "../../utils/computers/live-server-skills.js";
import type {
  CatalogEntry,
  SkillReadStatus,
} from "../../utils/computers/server-skill-reads.js";
import {
  planWithLiveServerSkills,
  type TurnSkills,
} from "../environments/turn-skills.js";

/** Internal only. Never derive this from a chat request or a saved skill selection. */
export interface PreviewSkillTarget {
  manual?: true;
  benchmark?: BenchmarkSkillAccess & { approved: BenchmarkSkillScope };
  enabled: true;
  serverId: string;
  serverName: string;
  excludedUris: readonly string[];
  turnIndex: number;
}

interface SkillRead {
  skillUri: string;
  uri: string;
  status: SkillReadStatus;
  digest?: string;
  cache: "no-store" | "private" | "unknown";
}

export interface PreviewSkillEvidence {
  timedOut?: true;
  serverName: string;
  turnIndex: number;
  discovery: "complete" | "partial" | "error";
  skills: Array<{
    uri: string;
    manifestDigest: string;
    metadataDigest?: string;
    files: Array<{ uri: string; digest?: string; size?: number }>;
    delivery: "delivered" | "omitted" | "filtered";
  }>;
  reads: SkillRead[];
  readsTruncated?: true;
}

async function discover(
  manager: MCPClientManager,
  key: string,
  signal?: AbortSignal,
) {
  let receivedPage = false;
  const deadline = AbortSignal.timeout(LIVE_SERVER_SKILLS_DEADLINE_MS);
  const bounded = signal ? AbortSignal.any([deadline, signal]) : deadline;
  try {
    const listing = await listServerSkillCatalog(manager, key, {
      signal: bounded,
      cacheMode: "bypass",
      onPage: () => {
        receivedPage = true;
      },
    });
    return {
      listing,
      discovery: listing.rejected.length ? "partial" : "complete",
    } as const;
  } catch {
    signal?.throwIfAborted();
    // Never log a server's response or treat an interrupted list as empty.
    return { discovery: receivedPage ? "partial" : "error", timedOut: deadline.aborted } as const;
  }
}

function readCache(listing: ServerSkillListing): SkillRead["cache"] {
  if (listing.ttlMs === 0) return "no-store";
  return listing.cacheScope === "private" ? "private" : "unknown";
}

// Run evidence excludes URI credentials and transient query or fragment data.
function storableUri(uri: string) {
  return (
    /^[a-z][a-z0-9+.-]*:/i.test(uri) &&
    !/^(data|javascript):/i.test(uri) &&
    !/[?#\s\p{Cc}]/u.test(uri) &&
    !/^[^:]+:\/\/[^/]*@/.test(uri) &&
    Buffer.byteLength(uri) <= 2048
  );
}

function sha256(digest: string) {
  return /^sha256:([0-9a-f]{64})$/.exec(digest)?.[1];
}

// Count the serialized record, including separators. Never truncate a manifest.
function evidenceWriter(evidence: PreviewSkillEvidence) {
  // Each of the 128 delivery labels can grow from "filtered" to "delivered".
  let remaining = 512 * 1024 - 128 - Buffer.byteLength(JSON.stringify(evidence));
  return function append<T>(rows: T[], row: T, limit: number) {
    const bytes =
      Buffer.byteLength(JSON.stringify(row)) + Number(rows.length > 0);
    if (rows.length >= limit || bytes > remaining) {
      return false;
    }
    remaining -= bytes;
    rows.push(row);
    return true;
  };
}

type SkillTarget = Pick<
  PreviewSkillTarget,
  "serverId" | "serverName" | "excludedUris"
>;

/** Planning only records the listing. Never fetch files or construct model tools. */
export async function observeBenchmarkSkillScope(args: {
  target: SkillTarget;
  manager: MCPClientManager;
  access: BenchmarkSkillAccess;
  signal?: AbortSignal;
}) {
  const { manager, target, access, signal } = args;
  const { evidence } = await readCatalog(
    manager,
    { ...target, turnIndex: 0 },
    target.serverId,
    signal,
    access,
  );
  return benchmarkScopeFromEvidence(
    access.environmentId,
    target.serverId,
    target.excludedUris,
    evidence,
  );
}

export async function preparePreviewSkillTurn(args: {
  target: PreviewSkillTarget;
  manager: MCPClientManager;
  selectedServers?: string[];
  groups?: ConnectionsByServerId;
  plan?: TurnSkills;
  modelContextTokens?: number;
  signal?: AbortSignal;
}) {
  const { target, manager, plan, selectedServers, groups } = args;
  const { serverId, serverName, benchmark } = target;
  if (
    target.enabled !== true ||
    !selectedServers?.includes(serverId) ||
    plan?.runtime.kind !== "agent" ||
    plan.agent?.kind === "live" ||
    plan.set.serverSkills.length ||
    plan.set.liveServerSkills
  ) {
    throw new Error(
      "Live preview requires the built-in agent and a selected server without server skill pins.",
    );
  }
  const accounts = groups?.[serverId];
  if (
    accounts &&
    (accounts.length !== 1 || accounts[0]?.serverId !== serverId)
  ) {
    throw new Error("Select exactly one account for the preview server.");
  }
  const key = accounts?.[0]?.key ?? serverId;
  if (!manager.hasServer(key) || !serverSkillsActive(manager, key)) {
    throw new Error("The preview connection does not support live skills.");
  }
  if (
    benchmark &&
    (accounts ||
      selectedServers.length !== 1 ||
      target.manual ||
      plan.set.pluginSkills.length ||
      plan.set.standaloneSkills.length ||
      plan.set.localSkills.length)
  ) {
    throw new BenchmarkSkillRefusal(
      "Use only the approved Benchmark server and skills.",
    );
  }
  if (
    benchmark &&
    (benchmark.approved?.environmentId !== benchmark.environmentId ||
      benchmark.approved?.serverId !== serverId ||
      benchmark.approved.accountRef !== "server:" + serverId)
  ) {
    throw new BenchmarkSkillRefusal(
      "The server skills changed after approval. Request a new Benchmark plan.",
    );
  }
  const { evidence, entries, serverSlug } = await readCatalog(
    manager,
    target,
    key,
    args.signal,
    benchmark,
  );
  if (benchmark) {
    benchmarkScopeFromEvidence(
      benchmark.environmentId,
      serverId,
      target.excludedUris,
      evidence,
      benchmark.approved,
    );
  }
  const snapshot = () => structuredClone(evidence);
  if (!entries.length || (target.manual && evidence.discovery !== "complete"))
    return { plan, snapshot };
  const prepared = planWithLiveServerSkills(
    { ...plan, agent: { kind: "frozen" }, serverSkillsVia: "agent-tools" },
    {
      manager,
      skills: entries,
      providers: [{ serverId: key, serverLabel: serverName, serverSlug }],
      listedOnly: true,
    },
    args.modelContextTokens,
  );
  const liveRefs = prepared.delivered.slice(plan.delivered.length);
  for (const row of evidence.skills) {
    const delivered = liveRefs.find((item) => item.skillId === row.uri);
    if (delivered)
      row.delivery = delivered.omittedFromCatalog ? "omitted" : "delivered";
  }
  // The Journey recorder accepts reads only for skills shown to the assistant.
  // Keep omissions in the evidence, but don't let a guessed URI load one.
  const live = prepared.set.liveServerSkills;
  if (benchmark && live) {
    const offered = new Set(
      liveRefs
        .filter((ref) => !ref.omittedFromCatalog)
        .map((ref) => ref.skillId),
    );
    if (!offered.size) return { plan, snapshot };
    live.skills = live.skills.filter((entry) => offered.has(entry.skillUri));
  }
  return { plan: prepared, snapshot };
}

async function readCatalog(
  manager: MCPClientManager,
  target: SkillTarget & { turnIndex: number },
  key: string,
  signal?: AbortSignal,
  access?: BenchmarkSkillAccess,
) {
  const { serverId, serverName, turnIndex, excludedUris } = target;
  const connection =
    access && benchmarkSkillConnection(manager, serverId, access, signal);
  if (connection) {
    if (
      excludedUris.length > 1024 ||
      new Set(excludedUris).size !== excludedUris.length ||
      excludedUris.some((uri) => !storableUri(uri))
    ) {
      throw new BenchmarkSkillRefusal("Review the excluded skill URIs.");
    }
    await connection.check();
  }
  const { listing, discovery, timedOut } = await discover(manager, key, signal);
  await connection?.check();
  const evidence: PreviewSkillEvidence = {
    ...(timedOut ? { timedOut: true } : {}),
    serverName,
    turnIndex,
    discovery,
    skills: [],
    reads: [],
  };
  const provider = assignServerSlugs([
    { serverId, serverLabel: serverName },
  ])[0];
  if (!provider) throw new Error("Missing preview server.");
  const { serverSlug } = provider;
  const entries: CatalogEntry[] = [];
  if (!listing) return { evidence, entries, serverSlug };
  const append = evidenceWriter(evidence);
  const assigned = await assignSkillRefs(serverSlug, listing.skills);
  const excluded = new Set(target.excludedUris);
  const owners = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const skill of listing.skills) {
    for (const { uri } of skill.resources) {
      const owner = owners.get(uri);
      if (owner) {
        ambiguous.add(owner);
        ambiguous.add(skill.skillUri);
        evidence.discovery = "partial";
      }
      owners.set(uri, skill.skillUri);
    }
  }
  let filesLeft = 1024;
  for (const { skill, ref } of assigned.sort((a, b) =>
    a.ref.localeCompare(b.ref),
  )) {
    const uri = skill.skillUri;
    const files = skill.resources.map((file) => ({
      uri: file.uri,
      digest: sha256(file.digest),
      ...(connection && file.size !== undefined && { size: file.size }),
    }));
    if (
      evidence.skills.length >= 128 ||
      files.length > filesLeft ||
      !storableUri(uri) ||
      files.some(
        (file) =>
          !storableUri(file.uri) ||
          (file.size !== undefined &&
            (!Number.isSafeInteger(file.size) || file.size < 0)),
      )
    ) {
      evidence.discovery = "partial";
      continue;
    }
    filesLeft -= files.length;
    if (files.some((file) => !file.digest)) {
      evidence.discovery = "partial";
      continue;
    }
    if (
      !append(
        evidence.skills,
        {
          uri,
          files,
          manifestDigest: await fullManifestDigest(skill.resources),
          ...(connection && {
            metadataDigest: canonicalDigest([skill.name, skill.description]),
          }),
          delivery: "filtered",
        },
        128,
      )
    ) {
      evidence.discovery = "partial";
      continue;
    }
    const filtered = excluded.has(uri) || files.some((file) => excluded.has(file.uri));
    const invalid =
      ambiguous.has(uri) ||
      skill.unloadable ||
      !files.some((file) => file.uri === uri);
    if (filtered || invalid) {
      if (invalid && (connection || !filtered)) evidence.discovery = "partial";
      continue;
    }
    entries.push({
      ...skill,
      ref,
      serverLabel: serverName,
      ...(connection && { readFresh: connection.readFresh }),
      onRead(fileUri, status) {
        const file = files.find((f) => f.uri === fileUri);
        // An arbitrary tool argument is not evidence of a server file.
        if (!file) return;
        const recorded = append(
          evidence.reads,
          {
            skillUri: uri,
            uri: fileUri,
            status,
            cache: readCache(listing),
            ...(status === "verified" ? { digest: file.digest } : {}),
          },
          256,
        );
        if (!recorded) evidence.readsTruncated = true;
      },
    });
  }
  return { evidence, entries, serverSlug };
}
