/**
 * What a climb's mock changed, read from the mock's versions. Without a round,
 * the hand-over: the best round's mock compared with round 0's unchanged one,
 * as changes to make in the real server and one prompt for a coding agent.
 * With a round, what that round changed compared with the round it was
 * measured against. The diff and its wording are the SDK's, so the climb page
 * says the same.
 */
import type { Context } from "hono";
import {
  handOverPrompt,
  handOverRounds,
  roundChanges,
  serverChanges,
  type HandOverRoundRecord,
  type MockDefinition,
  type ServerListing,
} from "@mcpjam/sdk/mocks";
import type {
  PlatformClimbChanges,
  PlatformClimbHandOver,
  PlatformClimbHandOverRound,
  PlatformClimbListing,
  PlatformClimbRoundChanges,
} from "@mcpjam/sdk/platform";
import { ErrorCode, WebRouteError } from "../web/errors.js";
import { readServerName, type ClimbRow } from "./climb-io.js";
import { readMock, type MockRow } from "./mock-server-io.js";

type ClimbFields = {
  _id: string;
  serverId: string;
  suiteId: string;
  bestRunId: string;
  runContext?: { clientName?: string; models?: string[] };
};

const listingState = (row: MockRow): PlatformClimbListing =>
  row.discovery ? "saved" : row.hasDiscovery ? "private" : "none";
const listingOf = (row: MockRow): ServerListing | undefined =>
  row.discovery ? (JSON.parse(row.discovery.listingJson) as ServerListing) : undefined;
const definitionOf = (row: MockRow): MockDefinition => JSON.parse(row.definitionJson) as MockDefinition;

/** One version of the climb's mock, with a plain refusal when the mock is gone (its versions go with it). */
async function version(c: Context, projectId: string, round: HandOverRoundRecord): Promise<MockRow> {
  try {
    return await readMock(c, projectId, round.mockServerId, round.mockVersion);
  } catch (error) {
    if (error instanceof WebRouteError && error.status === 404) {
      throw new WebRouteError(404, ErrorCode.NOT_FOUND, "This climb's mock was deleted, so its changes can't be read.");
    }
    throw error;
  }
}

/** "Claude Sonnet 4.5 on Claude Code", as far as the baseline run recorded it. */
function measuredWith(context: ClimbFields["runContext"]): string | undefined {
  const client = context?.clientName?.trim();
  const models = [...new Set((context?.models ?? []).map((m) => m.trim()).filter(Boolean))].join(", ");
  if (client && models) return `${models} on ${client}`;
  return client || models || undefined;
}

const listedRound = (round: HandOverRoundRecord): PlatformClimbHandOverRound => ({
  number: round.number,
  summary: round.summary,
  ...(round.decidedBy ? { decidedBy: round.decidedBy } : {}),
});

async function roundView(c: Context, projectId: string, climb: ClimbFields, rounds: HandOverRoundRecord[], number: number): Promise<PlatformClimbRoundChanges> {
  const round = rounds.find((r) => r.number === number);
  if (!round) throw new WebRouteError(404, ErrorCode.NOT_FOUND, `This climb has no round ${number}. Read the climb to see its rounds.`);
  // Round 0 is measured against the real server, which the mock follows wherever it states nothing.
  const against = round.kind === "change" ? rounds.find((r) => r.runId === round.againstRunId) : undefined;
  const after = await version(c, projectId, round);
  const before = against ? await version(c, projectId, against) : undefined;
  return {
    view: "round",
    climbId: String(climb._id),
    round: round.number,
    against: against?.number ?? null,
    mock: { id: after.mockId, name: after.name },
    listing: listingState(after),
    fromVersion: before?.version ?? null,
    toVersion: after.version,
    changes: roundChanges(before ? definitionOf(before) : undefined, definitionOf(after), listingOf(after)),
  };
}

async function handOverView(c: Context, projectId: string, climb: ClimbFields, rounds: HandOverRoundRecord[]): Promise<PlatformClimbHandOver> {
  const picked = handOverRounds(rounds, climb.bestRunId);
  const serverName = (await readServerName(c, projectId, climb.serverId)) ?? climb.serverId;
  const baseRow = picked.base ? await version(c, projectId, picked.base) : undefined;
  const best = picked.kept.length > 0 ? picked.best : undefined;
  const bestRow = best ? await version(c, projectId, best) : undefined;
  const shown = bestRow ?? baseRow;
  const listing = (bestRow && listingOf(bestRow)) ?? (baseRow && listingOf(baseRow));
  const keptRounds = picked.kept.map(listedRound);
  const revertedInside = picked.revertedInside.map(listedRound);
  const asPromptRound = (r: PlatformClimbHandOverRound) => ({ number: r.number, summary: r.summary, byMember: r.decidedBy === "member" });
  const changes = bestRow ? serverChanges(baseRow ? definitionOf(baseRow) : undefined, definitionOf(bestRow), listing) : [];
  return {
    view: "hand_over",
    climbId: String(climb._id),
    server: { id: climb.serverId, name: serverName },
    ...(shown ? { mock: { id: shown.mockId, name: shown.name } } : {}),
    listing: shown ? listingState(shown) : "none",
    bestRound: best?.number ?? null,
    fromVersion: baseRow?.version ?? null,
    toVersion: bestRow?.version ?? null,
    keptRounds,
    revertedInside,
    keptElsewhere: picked.keptElsewhere.map(listedRound),
    changes,
    prompt: handOverPrompt({
      serverName,
      measuredWith: measuredWith(climb.runContext),
      keptRounds: keptRounds.map(asPromptRound),
      revertedInside: revertedInside.map(asPromptRound),
      changes,
      suiteId: climb.suiteId,
      ...(best ? { bestRunId: best.runId } : {}),
      realValuesUnread: listing === undefined,
    }),
  };
}

export async function readClimbChanges(c: Context, projectId: string, read: ClimbRow, round?: number): Promise<PlatformClimbChanges> {
  const climb = read.climb as ClimbFields;
  // Each round row carries the fields the hand-over reads.
  const rounds = read.rounds as (HandOverRoundRecord & Record<string, unknown>)[];
  return round === undefined ? handOverView(c, projectId, climb, rounds) : roundView(c, projectId, climb, rounds, round);
}
