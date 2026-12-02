/**
 * How the New swarm flow talks about and previews the sponsored split of a
 * launch.
 *
 * Sponsored conversations are paid from MCPJam's per-user allowance; the rest
 * use the organization's credits. The backend decides the split when a run is
 * created. Everything here exists so the person launching sees the split BEFORE
 * anything runs. The server launch holds the launch to what they were shown
 * (`server/services/swarm-launch/funding.ts`), and the notices below say why
 * it refused or stopped one.
 */
import type {
  SwarmFundingPreview,
  SwarmFundingPreviewRunInput,
} from "@/lib/swarm-api";
import type { LaunchTarget } from "@/components/swarms/new-swarm-confirm-step";
import { sameEnvironmentSelection } from "@/components/swarms/reused-environment-move";

/**
 * The per-run overrides a launch sends, in one place so the preview asks about
 * EXACTLY the runs the launch will create.
 *
 * A just-created goal is born with the selection and iterations (`environmentIds`
 * is undefined on its target), so it sends none. A reused goal sends the
 * Describe selection when its stored fan-out differs from it, and the
 * iterations chosen on Confirm.
 */
export function launchRunOverrides(
  target: LaunchTarget,
  environmentIds: string[] | null,
): { environmentIds?: string[]; sessionsPerTarget?: number } {
  return {
    ...(environmentIds &&
    target.environmentIds !== undefined &&
    !sameEnvironmentSelection(target.environmentIds, environmentIds)
      ? { environmentIds }
      : {}),
    ...(target.sessionsPerTarget != null
      ? { sessionsPerTarget: target.sessionsPerTarget }
      : {}),
  };
}

/**
 * Targets a previous attempt persisted, with the iterations chosen NOW.
 *
 * The goals are real once the first launch attempt created them, and Confirm
 * stays editable. A persisted target keeps what it carries unless the person has
 * since moved that persona's counter, in which case the new count rides the
 * preview and the launch as the per-run override, the way a reused goal's does.
 * A counter that still reads what a just-created goal was born with sends
 * nothing, so an untouched swarm launches exactly as it did before.
 */
export function withChosenIterations(
  targets: readonly LaunchTarget[],
  chosen: Readonly<Record<string, number>>,
): LaunchTarget[] {
  return targets.map((target) => {
    const edited =
      target.iterationsKey !== undefined
        ? chosen[target.iterationsKey]
        : undefined;
    if (edited === undefined) return target;
    const current = target.sessionsPerTarget ?? target.bornIterations;
    return edited === current
      ? target
      : { ...target, sessionsPerTarget: edited };
  });
}

/**
 * The preview request for a launch's targets, in launch order.
 *
 * Every run is asked about as the swarm the launch makes it: the launch sends
 * `kind: "swarm"` for each run it creates. Left out, the backend resolves the
 * kind from the session count, so a goal with one conversation and no swarm of
 * its own previews as user testing (never sponsored), then launches as a swarm
 * (sponsored) and is refused for the split it was shown, on every attempt.
 */
export function fundingPreviewRuns(
  targets: readonly LaunchTarget[],
  environmentIds: string[] | null,
): SwarmFundingPreviewRunInput[] {
  return targets.map((target) => ({
    journeyRefId: target.journeyId,
    kind: "swarm",
    ...launchRunOverrides(target, environmentIds),
  }));
}

export interface FundingSplit {
  sponsored: number;
  credits: number;
  total: number;
}

/**
 * The split of a supported preview, or `null` when there is nothing to show:
 * sponsorship does not apply here, or the preview does not cover the runs asked
 * about (an older backend answering fewer runs must not read as a full split).
 */
export function fundingSplitOf(
  preview: SwarmFundingPreview,
  requestedRuns: number,
): FundingSplit | null {
  if (!preview.supported || preview.runs.length !== requestedRuns) return null;
  return preview.runs.reduce<FundingSplit>(
    (sum, run) => ({
      sponsored: sum.sponsored + run.sponsored,
      credits: sum.credits + run.credits,
      total: sum.total + run.total,
    }),
    { sponsored: 0, credits: 0, total: 0 },
  );
}

/**
 * Why Continue is off while the org is out of credits, or null. Only once no
 * conversation in the launch is known to be sponsored: the split says none, or
 * no allowance is left. A split still unknown (goals not created yet) may be
 * sponsored, so it never blocks.
 */
export function launchOutOfCreditsReason({
  outOfCreditsReason,
  split,
  pendingGoals,
  allowanceRemaining,
}: {
  outOfCreditsReason: string | null;
  split: FundingSplit | null;
  pendingGoals: number;
  allowanceRemaining: number | undefined;
}): string | null {
  if (outOfCreditsReason === null) return null;
  const noneSponsored =
    (split !== null && pendingGoals === 0 && split.sponsored === 0) ||
    allowanceRemaining === 0;
  return noneSponsored ? outOfCreditsReason : null;
}

const plural = (count: number, one: string, many: string) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

/**
 * Shown when the server refuses a launch before creating any run because
 * fewer conversations are sponsored than the split that was on screen, so
 * `credits` of them would now use org credits. Selecting Start swarm again
 * launches with the new split.
 */
export function fundingReviewNotice(credits: number): string {
  return `${plural(credits, "conversation", "conversations")} will now use org credits. Select Start swarm to launch.`;
}

/**
 * The final split check could not be made after a split was on screen. Launching
 * without it could move conversations onto the organization's credits, so
 * nothing is launched.
 */
export function fundingUnverifiedNotice(): string {
  return "We couldn't confirm how many conversations MCPJam covers. The swarm hasn’t started. Select Start swarm to try again.";
}

/**
 * A failure recorded earlier in the same launch pass, to say beside a funding
 * stop. The stops return before the launch's own summary, so without this a goal
 * that could not be created, or a run that failed before the split moved, was
 * never shown (and a deterministic failure behind a 409 looped on "review the
 * split" forever).
 */
export function alsoFailedNotice(failure: string): string {
  const sentence = failure.trim();
  return `Also, part of this launch failed: ${
    /[.!?]$/.test(sentence) ? sentence : `${sentence}.`
  }`;
}

/**
 * What a launch that did not fully go through says beside the runs that did
 * launch, so the explanation outlives the toast that announces it. "Launched 1
 * of 3 runs. Part of this launch failed: Network down." A launch that started
 * everything it created but was missing a goal says it the same way.
 */
export function launchOutcomeNotice({
  launched,
  total,
  failure,
}: {
  launched: number;
  total: number;
  failure: string;
}): string {
  const sentence = failure.trim();
  const count =
    launched === total
      ? `Launched ${launched} ${launched === 1 ? "run" : "runs"}.`
      : `Launched ${launched} of ${total} ${total === 1 ? "run" : "runs"}.`;
  return `${count} Part of this launch failed: ${
    /[.!?]$/.test(sentence) ? sentence : `${sentence}.`
  }`;
}

/**
 * The 409 case before anything launched: the backend refused the launch's
 * first run because its split had moved.
 *
 * The counts are that RUN's (`totalConversations` is its size, not the launch's),
 * so they are said to belong to it: "now 0 of 1" beside a 15-conversation split
 * reads as a contradiction.
 */
export function fundingChangedNotice(args: {
  actualSponsored: number;
  totalConversations: number;
}): string {
  const refused = `${args.actualSponsored.toLocaleString()} of its ${plural(
    args.totalConversations,
    "conversation",
    "conversations",
  )} sponsored`;
  return `MCPJam coverage changed before this launch started. A run now has ${refused}. Nothing was launched and nothing was moved to org credits. Select Start swarm to try again.`;
}

/**
 * A launch the server stopped partway because the split moved under its next
 * run. The launch record keeps no counts for that run, so none are quoted.
 * The remaining runs are pointed back to New swarm, the only place the split
 * is shown and checked: Goals launches a run with no preview, which would
 * start them on a split nobody looked at.
 */
export function fundingStoppedNotice(args: {
  launched: number;
  total: number;
  /**
   * The goals that were not started, by label, so the notice says which goals
   * are left rather than only how many.
   */
  remaining?: readonly string[];
}): string {
  const remaining = args.remaining ?? [];
  const notStarted =
    remaining.length > 0
      ? ` Not started: ${remaining.slice(0, MAX_NAMED_GOALS).join("; ")}${
          remaining.length > MAX_NAMED_GOALS
            ? ` and ${remaining.length - MAX_NAMED_GOALS} more`
            : ""
        }.`
      : "";
  return `Launched ${args.launched} of ${args.total} runs.${notStarted} Review the split in New swarm before launching the rest.`;
}

/** How many unstarted goals a notice names before it counts the rest. */
const MAX_NAMED_GOALS = 3;
