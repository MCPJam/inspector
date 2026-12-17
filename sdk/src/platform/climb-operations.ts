/**
 * The climb operations: start a climb from a finished eval run, read and stop
 * it, and register a round. A round tries one change on a mock of the climb's
 * server and reruns the climb's eval suite against that mock; the backend
 * compares the run with the best one so far and a rule keeps or reverts the
 * change. Every one is behind the `climbs-enabled` flag, which the backend
 * answers.
 */
import { z } from "zod";
import type { PlatformOperation, PlatformOperationContext, RunEvalSuiteInput, RunEvalSuiteResult } from "./operations.js";
import type { PlatformEvalRun } from "./types.js";
import {
  PROJECT_SELECTOR_DESCRIPTION,
  resolveProjectOrThrow,
  resolveSavedServer,
  toSelectedProjectInfo,
} from "./operation-support.js";
import type { PlatformExperimentLaunch } from "./climb-types.js";
import { noPermalink } from "./permalinks.js";
import { operationInputError } from "./resource-selectors.js";
import type { SelectedProjectInfo } from "./show-servers.js";
import type { PlatformClimbList, PlatformClimbChanges, PlatformClimbRead, PlatformClimbRunContext } from "./climb-types.js";
import {
  assertClimbRoundSignIn,
  climbRefusal,
  withClimbSignInLink,
} from "./climb-round-sign-in.js";

const text = z.string().trim().min(1);
const project = text.optional().describe(PROJECT_SELECTOR_DESCRIPTION);
const climb = text.describe("The climb's ID.");
/** New climbs count settled changes, including those waiting on a reviewer. */
const CHANGE_ROUND_LIMIT = 10;

const startInput = z.object({
  project,
  run: text.describe("The finished eval run to climb from. Its suite is the one every round reruns."),
  server: text.describe("The real server (name or ID) to improve. The run must have connected to it, and it must not be a mock."),
  targets: z
    .array(
      z.object({
        kind: z.enum(["pass_rate", "goal", "finding", "tokens", "tool_calls"]),
        findingId: text.optional().describe("For `finding`: an accepted finding whose fix is in the server or not yet placed, and that failed more than 2 iterations in the run."),
      })
    )
    .optional()
    .describe(
      "What the climb watches besides the pass rate and goal completion, which it always watches (goal completion whenever the run has goal grades, even when you pass targets). Add findings, tokens or tool calls here."
    ),
});
const getInput = z.object({
  project,
  climb,
  mock: text
    .optional()
    .describe(
      "A mock of the climb's server (name or ID) whose sign-in to show. Defaults to the latest round's mock."
    ),
});
const changesInput = z.object({
  project,
  climb,
  round: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("A round's number, to read what that round changed on the mock. Leave it out for the hand-over: what the climb kept, as changes to make in the real server."),
});
const listInput = z.object({ project });
const stopInput = z.object({ project, climb });
const submitInput = z.object({
  liveSkillsEnabled: z.literal(true).optional().describe("Use MCPJam’s built-in agent to discover the mock’s skills on each iteration. Enable on the unchanged mock and every change to test skill removals."),
  requestKey: text.max(200).describe("Stable key for one launch. Reuse only for an identical retry."),
  parent: z.number().int().nonnegative().optional().describe("Settled round whose mock you edited. Defaults to the best settled round or round 0."),
  removals: z.array(z.object({kind: z.enum(["tool", "skill"]), name: text})).optional().describe("One group hidden in this mock: tool names and full skill:// URIs. Attribute results to the group only."),
  removeAll: z.enum(["tools", "skills", "both"]).optional().describe("Expand the selected server’s saved parent listing. Hide those entries in the candidate mock first."),
  project,
  climb,
  mock: text.describe("The mock server (name or ID) holding the change, a mock of the climb's server."),
  version: z.number().int().min(1).optional().describe("The mock version you saved the change as. The run uses the mock as it is now, so the round is refused when the mock is at another version. Defaults to its current version."),
  aim: text.optional().describe("The key of the target this change aims to move, as the climb lists its targets. Required unless `kind` is `baseline`."),
  summary: z.string().trim().min(1).max(500).describe("What changed in the mock, in 500 characters or fewer."),
  kind: z
    .enum(["change", "baseline"])
    .optional()
    .describe("`baseline` runs the mock unchanged to measure the run-to-run noise. Defaults to `change`."),
});

export type StartClimbInput = z.infer<typeof startInput>;
export type GetClimbInput = z.infer<typeof getInput>;
export type GetClimbChangesInput = z.infer<typeof changesInput>;
export type ListClimbsInput = z.infer<typeof listInput>;
export type StopClimbInput = z.infer<typeof stopInput>;
export type SubmitClimbRoundInput = z.infer<typeof submitInput>;
type Scoped<T> = T & { project: SelectedProjectInfo };
export type StartClimbResult = Scoped<{
  climbId: string;
  /** The client and models every round runs with. */
  runContext?: PlatformClimbRunContext;
  /** Why the climb's numbers may not hold for the clients its users have. */
  warning?: string;
}>;
export type GetClimbResult = Scoped<PlatformClimbRead>;
export type GetClimbChangesResult = Scoped<PlatformClimbChanges>;
export type ListClimbsResult = Scoped<PlatformClimbList & { historyCoverage: "bounded" }>;
export type StopClimbResult = Scoped<{ stopped: true }>;
export type SubmitClimbRoundResult = Scoped<{
  climb: string;
  round: number;
  runId: string;
  mock: { id: string; name: string };
  version: number;
}>;

const noLink = noPermalink("no-addressable-resource", "A climb has no page of its own a link can name yet.");

/**
 * What starting a climb says when its client sends every tool's definition on
 * every step. Rounds run on that client, and many clients load tools only as
 * the model looks for them, so a gain measured here may not hold there.
 */
export function climbClientWarning(context?: PlatformClimbRunContext): string | undefined {
  if (context?.progressiveTools !== "off") return undefined;
  const client = context.clientName?.trim() || "The baseline run's client";
  return `${client} has Progressive tools off, so every round sends the model every tool's definition on every step. Clients such as Claude Code, Cursor and ChatGPT load tools only as the model looks for them, so a gain in tokens, or from a tool's description, may not hold there. To measure what their users see, run the suite on a client with Progressive tools on or Auto and climb from that run.`;
}

export const startClimbOperation: PlatformOperation<StartClimbInput, StartClimbResult> = {
  name: "start_climb",
  title: "Start a climb",
  description:
    "Start a climb from a finished eval run on one of the real servers that run connected to. A climb tries one change a round on a mock of that server, reruns the run's eval suite against the mock with the run's client and models, and compares the result with the best run so far. It always watches the pass rate, and goal completion whenever the run has goal grades, even when you pass targets. Targets add an accepted finding whose fix is in the server or not yet placed, mean tokens or mean tool calls of passed sessions. A finding with 2 or fewer failed iterations in the run is refused (CLIMB_FINDING_NOT_USABLE): the rule keeps a change only when the finding's failures fall by more than 2 iterations, so no change aimed at it could be kept. Returns the climb's id, the client and models every round runs with (`runContext`), and a `warning` when that client sends every tool's definition on every step, which many clients do not.",
  readOnly: false,
  risk: "none",
  permalink: noLink,
  inputSchema: startInput,
  async execute(input, context) {
    const { client, signal } = context;
    const { project } = await resolveProjectOrThrow(context, input.project);
    const server = await resolveSavedServer(client, project, input.server, signal);
    const started = await client.startClimb(
      { projectId: project.id, runId: input.run, serverId: server.id, targets: input.targets },
      { signal }
    );
    const warning = climbClientWarning(started.runContext);
    return {
      climbId: started.id,
      ...(started.runContext ? { runContext: started.runContext } : {}),
      ...(warning ? { warning } : {}),
      project: toSelectedProjectInfo(project),
    };
  },
};

export const getClimbOperation: PlatformOperation<GetClimbInput, GetClimbResult> = {
  name: "get_climb",
  title: "Get a climb",
  description:
    "Read a climb: its server, the client and models its rounds run with (`runContext`, the baseline run's; absent on older climbs), with how that client gives the model the server's tools (`progressiveTools`: `off` sends every tool's definition on every step, `on` and `auto` let the model search for them, `native` is a real client's runtime), its targets, the baseline run's numbers for each target, which run is best so far, and its rounds in order. Each round says what changed, the mock version it ran, the target it aimed at, whether its run is still going, and once settled each target's move (better, worse, same or not compared), the cases whose numbers changed (`cases`, each with its passed iterations before and after; round 0's are where the unchanged mock differs from the real run), the verdict (kept, reverted or not decided) and the reasons. When present, `measurement` compares matched cases with the parent and the unchanged mock separately. Check each comparison’s status, reasons and next action. A measurement does not decide Keep or Revert. A member decides on these rounds. Older verdicts can come from a rule or a member: `decidedBy` says which, `decidedAt` when, and `decisionReason` gives a member's reason. `mock` shows the named mock, or else the latest round's: its sign-in when it asks for one (how it asks, the faults that are on, whether it differs from the baseline round's version) and your own sign-in, which rounds run as. A kept round is kept on a mock: the change held for that client and models on this suite's cases. Build it into the server and rerun the suite on the built server before calling it an improvement.",
  readOnly: true,
  permalink: noLink,
  inputSchema: getInput,
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const mock = input.mock
      ? await resolveSavedServer(
          context.client,
          project,
          input.mock,
          context.signal
        )
      : undefined;
    const read = await context.client.getClimb(
      {
        projectId: project.id,
        climbId: input.climb,
        ...(mock ? { mockId: mock.id } : {}),
      },
      { signal: context.signal }
    );
    return { ...read, project: toSelectedProjectInfo(project) };
  },
};

export const getClimbChangesOperation: PlatformOperation<GetClimbChangesInput, GetClimbChangesResult> = {
  name: "get_climb_changes",
  title: "Get a climb's changes",
  description:
    "Read what a climb's mock changed. Without `round`, the hand-over: the changes a server's owner makes in the server's code so it matches the best round's mock, compared with round 0's unchanged mock. Each change has an `instruction`, the real server's value now (`now`, read from the listing saved with the mock when `listing` is `saved`) and the value to set (`to`). `standIn` marks a change the mock answered by itself, such as saved answers or a tool the server lacks, which needs code written. `prompt` gives the same list as one prompt for a coding agent, `keptRounds` the kept rounds the best mock was built on, and `keptElsewhere` kept rounds it does not carry. With `round`, what that round changed on the mock compared with the round it was measured against, each field with its value before and after, so you can check that a round tried one change. When present, `skillEvidence` reports the skills the server offered, which reached the model, and which files were read. Missing or partial observations are unknown. A read cannot prove a skill caused the result. A kept change held on a mock for the climb's client and models on its suite's cases: build it into the server and rerun the suite before calling it an improvement.",
  readOnly: true,
  permalink: noLink,
  inputSchema: changesInput,
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const read = await context.client.getClimbChanges(
      { projectId: project.id, climbId: input.climb, round: input.round },
      { signal: context.signal }
    );
    return { ...read, project: toSelectedProjectInfo(project) };
  },
};

export const listClimbsOperation: PlatformOperation<ListClimbsInput, ListClimbsResult> = {
  name: "list_climbs",
  title: "List climbs",
  description:
    "List the project's climbs, newest first: each with its server, suite, baseline run, targets, state (ready, running or stopped) and best run so far. When available, previewTargets lists registered read-only builds, catalog hashes, allowed tools and expiry even before the first climb. This is a bounded history without continuation. Missing entries do not establish absence.",
  readOnly: true,
  permalink: noLink,
  inputSchema: listInput,
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const listed = await context.client.listClimbs({ projectId: project.id }, { signal: context.signal });
    return { ...listed, historyCoverage: "bounded", project: toSelectedProjectInfo(project) };
  },
};

export const stopClimbOperation: PlatformOperation<StopClimbInput, StopClimbResult> = {
  name: "stop_climb",
  title: "Stop a climb",
  description:
    "Stop a climb so it takes no more rounds. Rounds already running finish and are compared as usual. Stopping a stopped climb changes nothing.",
  readOnly: false,
  risk: "none",
  permalink: noPermalink("mutation-only"),
  inputSchema: stopInput,
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const stopped = await context.client.stopClimb(
      { projectId: project.id, climbId: input.climb },
      { signal: context.signal }
    );
    return { ...stopped, project: toSelectedProjectInfo(project) };
  },
};

/** Environment fields a composed stack carries; any other set field has no place in one. */
const COMPOSED_ENVIRONMENT_FIELDS = new Set([
  "id", "projectId", "name", "description", "adhoc", "hostId", "serverAttachmentId", "modelId", "modelSelection",
  "modelSelectionOrigin", "skillSelection", "secretSelection", "pluginVersionIds", "sandboxImageId", "revision",
  "archived", "archivedAt", "createdAt", "updatedAt",
]);

/**
 * A composed stack that repeats the baseline's environment: its client, model
 * (with effort), computer, skills, secrets and plugin versions, and the given
 * servers. One cell only, never the baseline's whole run group.
 */
async function composeOfEnvironment(
  context: Pick<PlatformOperationContext, "client" | "signal">,
  projectId: string,
  baseline: PlatformEvalRun,
  servers: string[]
): Promise<NonNullable<RunEvalSuiteInput["compose"]>> {
  const { client, signal } = context;
  const environment = await client.getEnvironment({ projectId, environmentId: baseline.environment!.id }, { signal });
  const unsupported = Object.entries(environment).find(
    ([field, value]) => value !== undefined && value !== null && !COMPOSED_ENVIRONMENT_FIELDS.has(field)
  );
  if (unsupported) {
    throw operationInputError(`The baseline run's environment sets "${unsupported[0]}", which a composed run cannot repeat. Start a climb from a run without it.`);
  }
  const ran = baseline.environment?.revision;
  if (typeof ran === "number" && ran !== environment.revision) {
    throw operationInputError(`The baseline run's environment changed since the run (revision ${ran}, now ${environment.revision}), so a round would not compare like with like. Start a new climb from a newer run.`);
  }
  const capabilities = await client.getEnvironmentCapabilities({ projectId }, { signal });
  if (capabilities.ephemeralEnvironmentLaunch !== true) {
    throw operationInputError("This MCPJam deployment cannot launch a composed run without attaching it to the suite, and a climb round must not change the suite. Upgrade the platform, then try again.");
  }
  // A legacy selection is read-only (own key, bare id), so a composed run repeats it by model id.
  const selection = environment.modelSelection?.source === "legacy" ? undefined : environment.modelSelection;
  const model = selection ? undefined : baseline.effectiveModelId ?? environment.modelId;
  return {
    client: environment.hostId,
    servers,
    ...(selection ? { modelSelection: selection } : {}),
    ...(model ? { model } : {}),
    ...(environment.sandboxImageId ? { computer: environment.sandboxImageId } : {}),
    ...(environment.skillSelection ? { skills: environment.skillSelection } : {}),
    ...(environment.secretSelection ? { secrets: environment.secretSelection } : {}),
    ...(environment.pluginVersionIds ? { pluginVersionIds: environment.pluginVersionIds } : {}),
  };
}

/**
 * The cases and iterations the baseline ran, read from its iterations: the case
 * ids unless they are exactly the suite's cases now, and the iterations of each
 * case when every case ran the same number. The same knobs keep the numbers
 * comparable, so a round is refused when it cannot run the baseline's cases.
 */
async function baselineKnobs(
  context: Pick<PlatformOperationContext, "client" | "signal">,
  projectId: string,
  suiteId: string,
  runId: string
): Promise<Pick<RunEvalSuiteInput, "cases" | "iterations">> {
  const { client, signal } = context;
  const counts = new Map<string, number>();
  let cursor: string | undefined;
  for (let page = 0; page < 50; page += 1) {
    const listed = await client.listEvalRunIterations({ projectId, runId, cursor, limit: 200 }, { signal });
    for (const iteration of listed.items) {
      if (iteration.testCaseId) counts.set(iteration.testCaseId, (counts.get(iteration.testCaseId) ?? 0) + 1);
    }
    cursor = listed.nextCursor ?? undefined;
    if (!cursor) break;
  }
  if (cursor) {
    throw operationInputError("The baseline run has more iterations than a round can read, so a round could not run the same cases. Start a climb from a smaller run.");
  }
  if (counts.size === 0) return {};
  const suiteCases = new Set((await client.listEvalCases({ projectId, suiteId }, { signal })).items.map((item) => item.id));
  const gone = [...counts.keys()].filter((id) => !suiteCases.has(id));
  if (gone.length > 0) {
    throw operationInputError(
      `The baseline run's case ${gone[0]} is no longer in the suite, so a round cannot rerun the baseline's cases. Start a new climb from a run of the suite as it is now.`
    );
  }
  const perCase = new Set(counts.values());
  const iterations = perCase.size === 1 ? [...perCase][0]! : undefined;
  return {
    ...(counts.size < suiteCases.size ? { cases: [...counts.keys()] } : {}),
    ...(iterations !== undefined && iterations <= 10 ? { iterations } : {}),
  };
}

/**
 * The one-off accounts the baseline chose for the servers a round keeps. A
 * round without them would run those servers on their configured accounts and
 * measure more than the mock's change. A case's own account still applies over
 * a one-off one, so only the run's own choices are repeated.
 */
function baselineRunAccounts(baseline: PlatformEvalRun, kept: readonly string[]): RunEvalSuiteInput["accounts"] {
  const chosen = new Map<string, string | undefined>();
  for (const account of baseline.accounts ?? []) {
    if (!kept.includes(account.serverId) || !account.cases?.some((entry) => entry.source === "run")) continue;
    const previous = chosen.get(account.serverId);
    if (!account.accountId || (chosen.has(account.serverId) && previous !== account.accountId)) {
      throw operationInputError(
        `The baseline run used the one-off account "${account.name}" on a server the round keeps, and a round cannot repeat it, so the round would not compare like with like. Start a climb from a run that used each server's configured account.`
      );
    }
    chosen.set(account.serverId, account.accountId);
  }
  if (chosen.size === 0) return undefined;
  return [...chosen].map(([serverId, accountId]) => ({ serverId, accountId: accountId! }));
}

type RunEvalSuite = {
  execute(input: RunEvalSuiteInput, context: PlatformOperationContext, round: {
    climbId: string;
    experiment: PlatformExperimentLaunch;
  }): Promise<RunEvalSuiteResult & { roundNumber?: number }>;
};

export function createSubmitClimbRoundOperation(
  runEvalSuite: RunEvalSuite
): PlatformOperation<SubmitClimbRoundInput, SubmitClimbRoundResult> {
  return {
    name: "submit_climb_round",
    title: "Submit a climb round",
    description:
      "Run one round of a climb. Requires experimentLaunchVersion 1. Registers before execution, repeating the baseline suite with the selected server replaced by its pinned mock. Reuse requestKey only for an identical retry. Attribute any change to the complete removal group, not individual entries. A member decides Keep or Revert. It returns at once with the round number and the run's ID; the run takes as long as the suite does, and get_climb shows the verdict once the backend has compared it. THIS STARTS AN EVAL RUN and consumes credits or provider keys. A change round needs `aim`, the key of the target the change should move; a `baseline` round runs the mock unchanged to measure noise. An iteration counts as failed unless MCPJam's own infrastructure lost it (a provider outage, a rate limit, running out of credits) or it was cancelled or skipped; a server error, a timeout and a model that ran out of context all count as failed. Refused for a stopped climb, for a change round before a baseline round has settled, while another round is running, while the mock has a fault on or asks for sign-in differently from the baseline round's version, and for a change round once 10 change rounds have settled (CLIMB_ROUND_LIMIT), since every extra round is another chance for noise to be kept. When the run is refused because your sign-in to the mock is missing or can't be used, the error's `signInUrl` opens the climb page where the person signs in: give it to them, wait, then submit again.",
    readOnly: false,
    risk: "spend",
    permalink: noLink,
    inputSchema: submitInput,
    async execute(input, context) {
      const { client, signal } = context;
      const kind = input.kind ?? "change";
      if (kind === "change" && !input.aim) {
        throw operationInputError("A change round needs `aim`, the key of the target the change should move. Read the climb to see its targets.");
      }
      const { project } = await resolveProjectOrThrow(context, input.project);
      const mock = await resolveSavedServer(client, project, input.mock, signal);
      const read = await client.getClimb(
        { projectId: project.id, climbId: input.climb, mockId: mock.id },
        { signal }
      );
      const { climb } = read;
      if (read.experimentLaunchVersion !== 1) {
        throw operationInputError("Isolated round launch is unavailable. Upgrade Inspector and enable the experiment preview before submitting.");
      }
      const currentVersion = async () => {
        const summary = await client.getMockServer({ projectId: project.id, mockId: mock.id }, { signal });
        if (summary.view !== "summary" || summary.id !== mock.id || summary.baseServerId !== climb.serverId) {
          throw operationInputError(
            `"${mock.name}" is not a mock of this climb's server, so a round on it would not test a change to that server. Name a mock made from server ${climb.serverId}, or make one with create_mock_server.`
          );
        }
        return summary.headVersion;
      };
      const receipt = (round: number, runId: string, version: number): SubmitClimbRoundResult => ({
        climb: climb.id, round, runId, version,
        mock: { id: mock.id, name: mock.name },
        project: toSelectedProjectInfo(project),
      });
      // Only the current actor receives an owned key from the authorized climb read.
      // Confirm mock access again, but never reconnect a registered run to the new head.
      const retry = read.rounds.find(r => r.retryOwned === true && r.requestKey && r.requestKey === input.requestKey);
      if (retry) {
        await currentVersion();
        await verifyRoundRetry(context, project.id, read, mock.id, input, retry);
        return receipt(retry.number, retry.runId, retry.mockVersion);
      }
      if (climb.state === "stopped") {
        throw operationInputError("This climb is stopped. Start a new climb to run more rounds.");
      }
      if (kind === "change" && !climb.targets.some((target) => target.key === input.aim)) {
        const keys = climb.targets.map((target) => target.key).join(", ");
        throw operationInputError(`"${input.aim}" is not a target of this climb. Its targets are: ${keys}.`);
      }

      // The backend registers one running round at a time, so a second one's paid run would go unrecorded.
      if (read.rounds.some((round) => round.status === "running")) {
        throw operationInputError("Another round of this climb is still running. Wait for it to settle, then submit the next.");
      }
      if (kind === "change" && !read.rounds.some((round) => round.kind === "baseline" && round.status === "settled")) {
        throw operationInputError("A change round needs a settled baseline round first. Run a round with kind `baseline` and wait for it to settle.");
      }
      // Older rounds only counted after a decision. Match both writer policies.
      const tried = read.rounds.filter(
        (round) => round.kind === "change" && (round.parentRunId
          ? round.status === "settled"
          : round.verdict === "kept" || round.verdict === "reverted")
      ).length;
      if (kind === "change" && tried >= CHANGE_ROUND_LIMIT) {
        throw climbRefusal(
          "CLIMB_ROUND_LIMIT",
          `This climb has reached its limit of ${tried} change rounds. Review the changes or start a new climb.`,
          {}
        );
      }

      const baseline = await client.getEvalRun({ projectId: project.id, runId: climb.baselineRunId }, { signal });
      // The servers the baseline connected to, with the climb's server swapped for the mock.
      const facts = await client.getEvalRunServerFacts({ projectId: project.id, runId: climb.baselineRunId }, { signal });
      const executed = facts.servers.map((server) => server.serverId);
      if (!executed.includes(climb.serverId)) {
        throw operationInputError("The baseline run's servers could not be read, so the mock cannot take the climb's server's place. Start a new climb from a run that connected to the server.");
      }
      const servers = executed.map((id) => (id === climb.serverId ? mock.id : id));
      const version = await currentVersion();
      if (input.version !== undefined && input.version !== version) {
        throw operationInputError(
          `The mock is at version ${version}, and a round runs the mock as it is now. Submit without a version to run version ${version}, or save version ${input.version}'s definition as the mock's next version first.`
        );
      }
      // Surface sign-in problems here before the writer checks them again at registration.
      assertClimbRoundSignIn(read, mock);
      const knobs = await baselineKnobs(context, project.id, climb.suiteId, climb.baselineRunId);
      const accounts = baselineRunAccounts(baseline, executed.filter((id) => id !== climb.serverId));

      let target: Pick<RunEvalSuiteInput, "servers" | "compose">;
      if (baseline.environment) {
        target = { compose: await composeOfEnvironment(context, project.id, baseline, servers) };
      } else {
        // A `servers` override carries no client, so a run on an attached client cannot be repeated this way.
        if (baseline.client?.source === "attached_host") {
          throw operationInputError(`The baseline run ran as the attached client "${baseline.client.name}", and a run with a servers override cannot name a client. Start a climb from a run that used an environment.`);
        }
        target = { servers };
      }
      const parent = kind === "change" ? read.rounds.find(r =>
        r.status === "settled" && (input.parent !== undefined ? r.number === input.parent :
          r.number === (climb.bestRound ?? 0))
      ) : undefined;
      if (kind === "change" && !parent?.runId) throw operationInputError("Name a settled parent round.");
      if (kind === "baseline" && (input.parent !== undefined || input.removeAll || input.removals?.length)) {
        throw operationInputError("A baseline must use the unchanged mock.");
      }
      if (parent && parent.mockServerId !== mock.id) throw operationInputError("Use the same mock as the parent round.");
      if (input.removeAll && input.removals) throw operationInputError("Choose a named group or removeAll, not both.");
      const removals = input.removeAll && parent
        ? await allRemovals(context, project.id, parent, input.removeAll)
        : input.removals ?? [];
      if (!input.liveSkillsEnabled && removals.some(item => item.kind === "skill")) {
        throw operationInputError("To remove skills, enable liveSkillsEnabled on the baseline and every change.");
      }
      const started = await runEvalSuite
        .execute(
          {
            project: project.id,
            suite: climb.suiteId,
            ...knobs,
            ...(accounts ? { accounts } : {}),
            ...target,
          },
          context,
          {
            climbId: climb.id,
            experiment: {
              ...(input.liveSkillsEnabled ? { liveSkillsEnabled: true } : {}),
              version: 1, requestKey: input.requestKey,
              baselineRunId: climb.baselineRunId, parentRunId: parent?.runId ?? climb.baselineRunId,
              mockServerId: mock.id, mockVersion: version, kind, aimKey: input.aim, summary: input.summary, removals,
            },
          }
        )
        .catch((error: unknown) => {
          throw withClimbSignInLink(error, {
            projectId: project.id,
            climbId: climb.id,
            mockId: mock.id,
          });
        });
      const runId = started.runId;
      if (!runId || started.roundNumber === undefined) {
        throw operationInputError("The launch response did not confirm registration. Check the climb before retrying.");
      }
      return receipt(started.roundNumber, runId, version);
    },
  };
}

/** Compare caller inputs with what was registered. Defaults stay frozen on the saved round. */
async function verifyRoundRetry(
  context: PlatformOperationContext,
  projectId: string,
  read: PlatformClimbRead,
  mockId: string,
  input: SubmitClimbRoundInput,
  saved: PlatformClimbRead["rounds"][number],
) {
  const conflict = () => climbRefusal(
    "IDEMPOTENCY_CONFLICT",
    "This request key belongs to a different round. Retry with the original inputs or use a new key for a different change.",
    {}
  );
  // A newer host can include a skill opt-in even when this client predates it.
  const liveSkills = (value: object) => "liveSkillsEnabled" in value && value.liveSkillsEnabled === true;
  if (
    read.climb.projectId !== projectId || read.climb.id !== input.climb || saved.climbId !== input.climb ||
    !saved.runId || saved.mockServerId !== mockId || saved.kind !== (input.kind ?? "change") ||
    saved.aimKey !== input.aim || saved.summary !== input.summary ||
    (input.version !== undefined && input.version !== saved.mockVersion) ||
    liveSkills(input) !== liveSkills(saved) || (input.removeAll && input.removals)
  ) throw conflict();
  const parent = read.rounds.find(r => r.runId === saved.parentRunId);
  if (saved.kind === "baseline") {
    if (saved.parentRunId !== read.climb.baselineRunId || input.parent !== undefined || input.removeAll) throw conflict();
  } else if (!parent || parent.mockServerId !== mockId || (input.parent !== undefined && parent.number !== input.parent)) {
    throw conflict();
  }
  const group = input.removeAll && parent
    ? await allRemovals(context, projectId, parent, input.removeAll)
    : input.removals ?? [];
  const removed = saved.removals;
  if (!removed || group.length !== removed.length) throw conflict();
  for (const [index, item] of group.entries()) {
    if (removed[index]?.kind !== item.kind || removed[index]?.name !== item.name) throw conflict();
  }
}

async function allRemovals(
  {client, signal}: PlatformOperationContext,
  projectId: string,
  parent: PlatformClimbRead["rounds"][number],
  scope: "tools" | "skills" | "both"
): Promise<PlatformExperimentLaunch["removals"]> {
  const entries: PlatformExperimentLaunch["removals"] = [];
  for (const family of ["tools", "resources"] as const) {
    if (family === "tools" ? scope === "skills" : scope === "tools") continue;
    let cursor: string | undefined;
    for (let page = 0; ; page++) {
      if (page >= 100) throw operationInputError("The parent listing is too large. Name a group instead.");
      const list = await client.getMockServer({
        projectId, mockId: parent.mockServerId, version: parent.mockVersion, family, cursor,
      }, {signal});
      if (list.view !== "list" || list.family !== family || list.listing !== "saved" || list.version !== parent.mockVersion || list.id !== parent.mockServerId) {
        throw operationInputError("The complete saved parent listing is unavailable.");
      }
      for (const entry of list.entries) {
        if (entry.hidden || entry.kind === "added" || (family === "resources" && !entry.name.startsWith("skill://"))) continue;
        entries.push({kind: family === "tools" ? "tool" : "skill", name: entry.name});
      }
      if (list.page.end) break;
      cursor = list.page.nextCursor;
      if (!cursor) throw operationInputError("The saved listing is incomplete.");
    }
  }
  if (!entries.length) throw operationInputError("The selected group is empty.");
  return entries;
}
