/**
 * The climb operations: start a climb from a finished eval run, read and stop
 * it, and register a round. A round tries one change on a mock of the climb's
 * server and reruns the climb's eval suite against that mock; the backend
 * compares the run with the best one so far and a rule keeps or reverts the
 * change. Every one is behind the `climbs-enabled` flag, which the backend
 * answers.
 */
import { z } from "zod";
import type {
  PlatformOperation,
  PlatformOperationContext,
  RunEvalSuiteInput,
  RunEvalSuiteResult,
} from "./operations.js";
import type { PlatformEvalRun } from "./types.js";
import {
  PROJECT_SELECTOR_DESCRIPTION,
  resolveProjectOrThrow,
  resolveSavedServer,
  toSelectedProjectInfo,
} from "./operation-support.js";
import { PlatformApiError } from "./errors.js";
import { noPermalink } from "./permalinks.js";
import { operationInputError } from "./resource-selectors.js";
import type { SelectedProjectInfo } from "./show-servers.js";
import type { PlatformClimb, PlatformClimbRead } from "./climb-types.js";
import {
  assertClimbRoundSignIn,
  withClimbSignInLink,
} from "./climb-round-sign-in.js";

const text = z.string().trim().min(1);
const project = text.optional().describe(PROJECT_SELECTOR_DESCRIPTION);
const climb = text.describe("The climb's ID.");

const startInput = z.object({
  project,
  run: text.describe(
    "The finished eval run to climb from. Its suite is the one every round reruns."
  ),
  server: text.describe(
    "The real server (name or ID) to improve. The run must have connected to it, and it must not be a mock."
  ),
  targets: z
    .array(
      z.object({
        kind: z.enum(["pass_rate", "goal", "finding", "tokens", "tool_calls"]),
        findingId: text
          .optional()
          .describe(
            "For `finding`: an accepted finding whose fix is in the server or not yet placed."
          ),
      })
    )
    .optional()
    .describe(
      "What the climb watches besides the pass rate and goal completion, which it always watches (goal completion when the run has it). Add findings, tokens or tool calls here."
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
const listInput = z.object({ project });
const stopInput = z.object({ project, climb });
const submitInput = z.object({
  project,
  climb,
  mock: text.describe(
    "The mock server (name or ID) holding the change, a mock of the climb's server."
  ),
  version: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      "The mock version you saved the change as. The run uses the mock as it is now, so the round is refused when the mock is at another version. Defaults to its current version."
    ),
  aim: text
    .optional()
    .describe(
      "The key of the target this change aims to move, as the climb lists its targets. Required unless `kind` is `baseline`."
    ),
  summary: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe("What changed in the mock, in 500 characters or fewer."),
  kind: z
    .enum(["change", "baseline"])
    .optional()
    .describe(
      "`baseline` runs the mock unchanged to measure the run-to-run noise. Defaults to `change`."
    ),
});

export type StartClimbInput = z.infer<typeof startInput>;
export type GetClimbInput = z.infer<typeof getInput>;
export type ListClimbsInput = z.infer<typeof listInput>;
export type StopClimbInput = z.infer<typeof stopInput>;
export type SubmitClimbRoundInput = z.infer<typeof submitInput>;
type Scoped<T> = T & { project: SelectedProjectInfo };
export type StartClimbResult = Scoped<{ climbId: string }>;
export type GetClimbResult = Scoped<PlatformClimbRead>;
export type ListClimbsResult = Scoped<{ climbs: PlatformClimb[] }>;
export type StopClimbResult = Scoped<{ stopped: true }>;
export type SubmitClimbRoundResult = Scoped<{
  climb: string;
  round: number;
  runId: string;
  mock: { id: string; name: string };
  version: number;
}>;

const noLink = noPermalink(
  "no-addressable-resource",
  "A climb has no page of its own a link can name yet."
);

export const startClimbOperation: PlatformOperation<
  StartClimbInput,
  StartClimbResult
> = {
  name: "start_climb",
  title: "Start a climb",
  description:
    "Start a climb from a finished eval run on one of the real servers that run connected to. A climb tries one change a round on a mock of that server, reruns the run's eval suite against the mock, and compares the result with the best run so far. Targets say what to watch: the pass rate always, goal completion when the run has it, an accepted finding whose fix is in the server or not yet placed, mean tokens or mean tool calls of passed sessions. Returns the climb's id.",
  readOnly: false,
  risk: "none",
  permalink: noLink,
  inputSchema: startInput,
  async execute(input, context) {
    const { client, signal } = context;
    const { project } = await resolveProjectOrThrow(context, input.project);
    const server = await resolveSavedServer(
      client,
      project,
      input.server,
      signal
    );
    const started = await client.startClimb(
      {
        projectId: project.id,
        runId: input.run,
        serverId: server.id,
        targets: input.targets,
      },
      { signal }
    );
    return { climbId: started.id, project: toSelectedProjectInfo(project) };
  },
};

export const getClimbOperation: PlatformOperation<
  GetClimbInput,
  GetClimbResult
> = {
  name: "get_climb",
  title: "Get a climb",
  description:
    "Read a climb: its server, its targets, the baseline run's numbers for each target, which run is best so far, and its rounds in order. Each round says what changed, the mock version it ran, the target it aimed at, whether its run is still going, and once settled each target's move (better, worse, same or not compared), the verdict (kept, reverted or not decided) and the reasons. A round's verdict is set by a rule when its run ends, and a member can overrule it. `mock` shows the named mock, or else the latest round's: its sign-in when it asks for one (how it asks, the faults that are on, whether it differs from the baseline round's version) and your own sign-in, which rounds run as.",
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

export const listClimbsOperation: PlatformOperation<
  ListClimbsInput,
  ListClimbsResult
> = {
  name: "list_climbs",
  title: "List climbs",
  description:
    "List the project's climbs, newest first: each with its server, suite, baseline run, targets, state (ready, running or stopped) and best run so far.",
  readOnly: true,
  permalink: noLink,
  inputSchema: listInput,
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const listed = await context.client.listClimbs(
      { projectId: project.id },
      { signal: context.signal }
    );
    return { ...listed, project: toSelectedProjectInfo(project) };
  },
};

export const stopClimbOperation: PlatformOperation<
  StopClimbInput,
  StopClimbResult
> = {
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
  "id",
  "projectId",
  "name",
  "description",
  "adhoc",
  "hostId",
  "serverAttachmentId",
  "modelId",
  "modelSelection",
  "modelSelectionOrigin",
  "skillSelection",
  "secretSelection",
  "pluginVersionIds",
  "sandboxImageId",
  "revision",
  "archived",
  "archivedAt",
  "createdAt",
  "updatedAt",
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
  const environment = await client.getEnvironment(
    { projectId, environmentId: baseline.environment!.id },
    { signal }
  );
  const unsupported = Object.entries(environment).find(
    ([field, value]) =>
      value !== undefined &&
      value !== null &&
      !COMPOSED_ENVIRONMENT_FIELDS.has(field)
  );
  if (unsupported) {
    throw operationInputError(
      `The baseline run's environment sets "${unsupported[0]}", which a composed run cannot repeat. Start a climb from a run without it.`
    );
  }
  const ran = baseline.environment?.revision;
  if (typeof ran === "number" && ran !== environment.revision) {
    throw operationInputError(
      `The baseline run's environment changed since the run (revision ${ran}, now ${environment.revision}), so a round would not compare like with like. Start a new climb from a newer run.`
    );
  }
  const capabilities = await client.getEnvironmentCapabilities(
    { projectId },
    { signal }
  );
  if (capabilities.ephemeralEnvironmentLaunch !== true) {
    throw operationInputError(
      "This MCPJam deployment cannot launch a composed run without attaching it to the suite, and a climb round must not change the suite. Upgrade the platform, then try again."
    );
  }
  // A legacy selection is read-only (own key, bare id), so a composed run repeats it by model id.
  const selection =
    environment.modelSelection?.source === "legacy"
      ? undefined
      : environment.modelSelection;
  const model = selection
    ? undefined
    : (baseline.effectiveModelId ?? environment.modelId);
  return {
    client: environment.hostId,
    servers,
    ...(selection ? { modelSelection: selection } : {}),
    ...(model ? { model } : {}),
    ...(environment.sandboxImageId
      ? { computer: environment.sandboxImageId }
      : {}),
    ...(environment.skillSelection
      ? { skills: environment.skillSelection }
      : {}),
    ...(environment.secretSelection
      ? { secrets: environment.secretSelection }
      : {}),
    ...(environment.pluginVersionIds
      ? { pluginVersionIds: environment.pluginVersionIds }
      : {}),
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
    const listed = await client.listEvalRunIterations(
      { projectId, runId, cursor, limit: 200 },
      { signal }
    );
    for (const iteration of listed.items) {
      if (iteration.testCaseId)
        counts.set(
          iteration.testCaseId,
          (counts.get(iteration.testCaseId) ?? 0) + 1
        );
    }
    cursor = listed.nextCursor ?? undefined;
    if (!cursor) break;
  }
  if (cursor) {
    throw operationInputError(
      "The baseline run has more iterations than a round can read, so a round could not run the same cases. Start a climb from a smaller run."
    );
  }
  if (counts.size === 0) return {};
  const suiteCases = new Set(
    (await client.listEvalCases({ projectId, suiteId }, { signal })).items.map(
      (item) => item.id
    )
  );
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
function baselineRunAccounts(
  baseline: PlatformEvalRun,
  kept: readonly string[]
): RunEvalSuiteInput["accounts"] {
  const chosen = new Map<string, string | undefined>();
  for (const account of baseline.accounts ?? []) {
    if (
      !kept.includes(account.serverId) ||
      !account.cases?.some((entry) => entry.source === "run")
    )
      continue;
    const previous = chosen.get(account.serverId);
    if (
      !account.accountId ||
      (chosen.has(account.serverId) && previous !== account.accountId)
    ) {
      throw operationInputError(
        `The baseline run used the one-off account "${account.name}" on a server the round keeps, and a round cannot repeat it, so the round would not compare like with like. Start a climb from a run that used each server's configured account.`
      );
    }
    chosen.set(account.serverId, account.accountId);
  }
  if (chosen.size === 0) return undefined;
  return [...chosen].map(([serverId, accountId]) => ({
    serverId,
    accountId: accountId!,
  }));
}

type RunEvalSuite = Pick<
  PlatformOperation<RunEvalSuiteInput, RunEvalSuiteResult>,
  "execute"
>;

/**
 * `submit_climb_round` starts a run through `run_eval_suite`, so it is made
 * from that operation: `operations.ts` defines both, and this module never
 * imports it for a value.
 */
export function createSubmitClimbRoundOperation(
  runEvalSuite: RunEvalSuite
): PlatformOperation<SubmitClimbRoundInput, SubmitClimbRoundResult> {
  return {
    name: "submit_climb_round",
    title: "Submit a climb round",
    description:
      "Run one round of a climb. Reruns the climb's eval suite the way the baseline run ran, with the climb's server replaced by the mock you name, then registers the round with the new run. It returns at once with the round number and the run's ID; the run takes as long as the suite does, and get_climb shows the verdict once the backend has compared it. THIS STARTS AN EVAL RUN and consumes credits or provider keys. A change round needs `aim`, the key of the target the change should move; a `baseline` round runs the mock unchanged to measure noise. Refused for a stopped climb, for a change round before a baseline round has settled, while another round is running, and while the mock has a fault on or asks for sign-in differently from the baseline round's version. When the run is refused because your sign-in to the mock is missing or can't be used, the error's `signInUrl` opens the climb page where the person signs in: give it to them, wait, then submit again.",
    readOnly: false,
    risk: "spend",
    permalink: noLink,
    inputSchema: submitInput,
    async execute(input, context) {
      const { client, signal } = context;
      const kind = input.kind ?? "change";
      if (kind === "change" && !input.aim) {
        throw operationInputError(
          "A change round needs `aim`, the key of the target the change should move. Read the climb to see its targets."
        );
      }
      const { project } = await resolveProjectOrThrow(context, input.project);
      const mock = await resolveSavedServer(
        client,
        project,
        input.mock,
        signal
      );
      const read = await client.getClimb(
        { projectId: project.id, climbId: input.climb, mockId: mock.id },
        { signal }
      );
      const { climb } = read;
      if (climb.state === "stopped") {
        throw operationInputError(
          "This climb is stopped. Start a new climb to run more rounds."
        );
      }
      if (
        kind === "change" &&
        !climb.targets.some((target) => target.key === input.aim)
      ) {
        const keys = climb.targets.map((target) => target.key).join(", ");
        throw operationInputError(
          `"${input.aim}" is not a target of this climb. Its targets are: ${keys}.`
        );
      }

      // The backend registers one running round at a time, so a second one's paid run would go unrecorded.
      if (read.rounds.some((round) => round.status === "running")) {
        throw operationInputError(
          "Another round of this climb is still running. Wait for it to settle, then submit the next."
        );
      }
      if (
        kind === "change" &&
        !read.rounds.some(
          (round) => round.kind === "baseline" && round.status === "settled"
        )
      ) {
        throw operationInputError(
          "A change round needs a settled baseline round first. Run a round with kind `baseline` and wait for it to settle."
        );
      }

      const baseline = await client.getEvalRun(
        { projectId: project.id, runId: climb.baselineRunId },
        { signal }
      );
      // The servers the baseline connected to, with the climb's server swapped for the mock.
      const facts = await client.getEvalRunServerFacts(
        { projectId: project.id, runId: climb.baselineRunId },
        { signal }
      );
      const executed = facts.servers.map((server) => server.serverId);
      if (!executed.includes(climb.serverId)) {
        throw operationInputError(
          "The baseline run's servers could not be read, so the mock cannot take the climb's server's place. Start a new climb from a run that connected to the server."
        );
      }
      const servers = executed.map((id) =>
        id === climb.serverId ? mock.id : id
      );
      const summary = await client.getMockServer(
        { projectId: project.id, mockId: mock.id },
        { signal }
      );
      if (
        summary.view !== "summary" ||
        summary.baseServerId !== climb.serverId
      ) {
        throw operationInputError(
          `"${mock.name}" is not a mock of this climb's server, so a round on it would not test a change to that server. Name a mock made from server ${climb.serverId}, or make one with create_mock_server.`
        );
      }
      // The run reads the mock as it is when each call happens, so a round can
      // only run, and record, the mock's current version.
      const version = summary.headVersion;
      if (input.version !== undefined && input.version !== version) {
        throw operationInputError(
          `The mock is at version ${version}, and a round runs the mock as it is now. Submit without a version to run version ${version}, or save version ${input.version}'s definition as the mock's next version first.`
        );
      }
      // Faults and a changed sign-in are refused at registration, after the run has spent.
      assertClimbRoundSignIn(read, mock);
      const knobs = await baselineKnobs(
        context,
        project.id,
        climb.suiteId,
        climb.baselineRunId
      );
      const accounts = baselineRunAccounts(
        baseline,
        executed.filter((id) => id !== climb.serverId)
      );

      let target: Pick<RunEvalSuiteInput, "servers" | "compose">;
      if (baseline.environment) {
        target = {
          compose: await composeOfEnvironment(
            context,
            project.id,
            baseline,
            servers
          ),
        };
      } else {
        // A `servers` override carries no client, so a run on an attached client cannot be repeated this way.
        if (baseline.client?.source === "attached_host") {
          throw operationInputError(
            `The baseline run ran as the attached client "${baseline.client.name}", and a run with a servers override cannot name a client. Start a climb from a run that used an environment.`
          );
        }
        target = { servers };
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
          context
        )
        .catch((error: unknown) => {
          throw withClimbSignInLink(error, {
            projectId: project.id,
            climbId: climb.id,
            mockId: mock.id,
          });
        });
      const runId = started.runId;
      if (!runId) {
        throw operationInputError(
          "The suite's run did not start, so no round was registered. Try again."
        );
      }
      const submitted = await client
        .submitClimbRound(
          {
            projectId: project.id,
            climbId: climb.id,
            mockServerId: mock.id,
            mockVersion: version,
            runId,
            kind,
            aimKey: input.aim,
            summary: input.summary,
          },
          { signal }
        )
        .catch(async (error: unknown) => {
          // The platform refused the round, so its run would go on unrecorded at
          // full cost. A failure without an answer may have registered it: keep that run.
          if (
            !(error instanceof PlatformApiError) ||
            error.status < 400 ||
            error.status >= 500
          )
            throw error;
          const cancelled = await client
            .cancelEvalRun({ projectId: project.id, runId }, { signal })
            .then(
              () => true,
              () => false
            );
          if (cancelled) throw error;
          throw operationInputError(
            `${error.message} Its run ${runId} could not be cancelled and is still running: cancel it with cancel_eval_run.`
          );
        });
      return {
        climb: climb.id,
        round: submitted.number,
        runId,
        mock: { id: mock.id, name: mock.name },
        version,
        project: toSelectedProjectInfo(project),
      };
    },
  };
}
