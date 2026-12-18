import { useRef, useState } from "react";
import { useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { Button } from "@mcpjam/design-system/button";
import {
  PlatformApiClient,
  type PlatformBenchmarkPlan,
  type RunEvalJourneyBody,
} from "@mcpjam/sdk/platform";
import { useSoftQuery } from "@/hooks/use-soft-query";
import { authFetch } from "@/lib/session-token";
import type { JourneyRunAttempt } from "@/lib/evals/journey-run-selection";

type Selection = {
  projectId: string;
  suiteId: string;
  caseId: string;
  revisionId: string;
  environmentId: string;
};
type Props = {
  selection: Selection;
  revision: number;
  environmentRevision: number;
  benchmark?: boolean;
  attempt: JourneyRunAttempt | null;
  onBusy: (busy: boolean) => void;
  remember: (attempt: JourneyRunAttempt | null) => void;
  open: (suiteId: string, runId: string) => void;
};
type Reference = { projectId: string; requestId: string };
type Capability = Extract<
  RunEvalJourneyBody["reviewedCapability"],
  { testAccount: string }
>;
type Review = Reference & {
  status: string;
  allowanceId?: string;
  suiteId: string;
  planHash: string;
  inputHash: string;
  expiresAt: number;
  stale?: boolean;
  limitMicros: number;
  requiredMicros: number;
  requiresNarrowing: boolean;
  verification?: unknown;
  allowedVariants: string[];
  cells: {
    environmentId: string;
    environmentRevision?: number;
    journeyRevision?: number;
    testAccount?: string;
    reason?: string;
    maximumMicros?: number;
    repetition: number;
    judgeModel?: string;
    mock?: unknown;
  }[];
};

function requestFor({ projectId, suiteId, caseId, environmentId }: Selection) {
  return {
    projectId,
    suiteId,
    caseIds: [caseId],
    environmentIds: [environmentId],
    repetitions: 1,
  };
}
const propose = makeFunctionReference<
  "mutation",
  {
    request: ReturnType<typeof requestFor>;
    planHash: string;
    inputHash: string;
  },
  Reference
>("evalRunStarts:requestBenchmarkApproval");
const decide = makeFunctionReference<
  "mutation",
  Reference & { approve: true },
  null
>("evalRunStarts:decideBenchmarkApproval");

function api() {
  return new PlatformApiClient({
    baseUrl: "/api/v1",
    getAuth: () => "",
    fetch(input, init) {
      const headers = new Headers(init?.headers);
      headers.delete("authorization");
      return authFetch(input, { ...init, headers });
    },
  });
}

function accountFor(
  plan: PlatformBenchmarkPlan,
  { selection, revision, environmentRevision }: ReviewTarget,
) {
  const { caseId, revisionId, environmentId } = selection;
  const [entry] = plan.cases;
  const [cell] = plan.cells;
  const [environment] = plan.environments;
  const matches = (pin: PlatformBenchmarkPlan["pins"][number]) =>
    pin?.testCaseId === caseId && pin.evalScenarioRevisionId === revisionId;
  if (
    plan.blocked ||
    plan.requiresNarrowing !== false ||
    plan.skillScope ||
    !plan.planHash ||
    !plan.inputHash ||
    plan.repetitions !== 1 ||
    plan.caseIds.length !== 1 ||
    plan.caseIds[0] !== caseId ||
    plan.environmentIds.length !== 1 ||
    plan.environmentIds[0] !== environmentId ||
    plan.environments.length !== 1 ||
    environment.environmentId !== environmentId ||
    environment.revision !== environmentRevision ||
    environment.reason ||
    plan.pins.length !== 1 ||
    !matches(plan.pins[0]) ||
    plan.cases.length !== 1 ||
    !matches(entry.pin) ||
    entry.simulation ||
    entry.journeyRevision !== revision ||
    entry.judgeEnabled !== false ||
    plan.cells.length !== 1 ||
    !matches(cell) ||
    cell.cellIndex !== 0 ||
    cell.environmentId !== environmentId ||
    cell.repetition !== 1 ||
    cell.reason ||
    cell.mock ||
    cell.preview ||
    cell.maximumMicros !== 0 ||
    typeof cell.testAccount !== "string" ||
    !cell.testAccount.trim()
  )
    return null;
  return cell.testAccount;
}

type ReviewTarget = Pick<Props, "selection" | "revision" | "environmentRevision">;

export function useTestAccountReview(target: ReviewTarget | null) {
  const { data: plan, error } = useSoftQuery<PlatformBenchmarkPlan>(
    "testSuites:planBenchmark",
    target ? requestFor(target.selection) : "skip",
  );
  if (!target || error || !plan) return null;
  const account = accountFor(plan, target);
  return account ? { ...target, plan, account } : null;
}

type ReviewedProps = Props & { plan: PlatformBenchmarkPlan; account: string };

export function TestAccountReview(props: ReviewedProps) {
  const { plan, account } = props;
  return (
    <Approval
      key={JSON.stringify([
        props.selection,
        plan.planHash,
        plan.inputHash,
        account,
        props.benchmark,
      ])}
      {...props}
    />
  );
}

function Approval(props: ReviewedProps) {
  const {
    selection,
    plan,
    account,
    benchmark,
    attempt,
    remember,
    open,
    onBusy,
  } = props;
  const { projectId, suiteId, caseId, revisionId, environmentId } = selection;
  const { planHash, inputHash } = plan;
  const request = requestFor(selection);
  const body = {
    suiteId,
    caseId,
    revisionId,
    environmentId,
    testAccount: true as const,
  };
  const requestApproval = useMutation(propose);
  const approve = useMutation(decide);
  const [pending, setPending] = useState<{
    ref: Reference;
    capability?: Capability;
  }>();
  const { data, error } = useSoftQuery<Review>(
    "evalRunStarts:reviewBenchmarkApproval",
    pending?.ref ?? "skip",
  );
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const cell = data?.cells[0];
  const valid =
    data &&
    cell &&
    data.projectId === projectId &&
    data.suiteId === suiteId &&
    data.requestId === pending?.ref.requestId &&
    data.planHash === planHash &&
    data.inputHash === inputHash &&
    data.limitMicros === 0 &&
    data.requiredMicros === 0 &&
    !data.stale &&
    !data.verification &&
    data.allowedVariants.length === 1 &&
    data.allowedVariants[0] === "benchmark" &&
    data.requiresNarrowing === false &&
    data.expiresAt > Date.now() &&
    data.cells.length === 1 &&
    !cell.reason &&
    !cell.mock &&
    !cell.judgeModel &&
    cell.environmentId === environmentId &&
    cell.environmentRevision === props.environmentRevision &&
    cell.journeyRevision === props.revision &&
    cell.repetition === 1 &&
    cell.maximumMicros === 0 &&
    cell.testAccount === account;
  const allowanceId =
    valid && data.status === "active" ? data.allowanceId : undefined;
  const previous = attempt?.reviewed;
  const changed =
    previous &&
    (previous.benchmark !== !!benchmark ||
      previous.planHash !== planHash ||
      previous.inputHash !== inputHash ||
      (!!data && previous.allowanceId !== allowanceId));
  const refused =
    error || changed ||
    (data &&
      (!valid || (!allowanceId && data.status !== "pending")));

  async function review() {
    let capability: Capability | undefined;
    if (!benchmark) {
      const { journeyCapability: result } = await api().estimateEvalJourney({
        projectId,
        body,
      });
      if (
        !("testAccount" in result) ||
        result.available !== true ||
        result.testAccount !== account ||
        result.maximumMicros !== 0 ||
        result.planHash !== planHash ||
        result.inputHash !== inputHash ||
        result.selection.projectId !== projectId ||
        result.selection.testAccount !== true ||
        result.selection.suiteId !== suiteId ||
        result.selection.caseId !== caseId ||
        result.selection.environmentId !== environmentId ||
        result.selection.revisionId !== revisionId ||
        result.selection.runRole
      )
        throw new Error("Journey changed");
      capability = result;
    }
    const ref = previous
      ? { projectId, requestId: previous.requestId }
      : await requestApproval({ request, planHash, inputHash });
    if (ref.projectId !== projectId || !ref.requestId)
      throw new Error("Request changed");
    setPending({ ref, capability });
  }

  async function run(allowanceId: string) {
    if (!pending) return;
    const key = attempt?.key ?? crypto.randomUUID();
    const reviewed = { allowanceId, planHash, inputHash };
    remember({
      environmentId, key,
      reviewed: { ...reviewed, requestId: pending.ref.requestId, benchmark: !!benchmark },
    });
    let runId;
    if (benchmark) {
      const result = await api().runEvalBenchmark({
        projectId,
        body: {
          suiteId,
          caseIds: request.caseIds,
          environmentIds: request.environmentIds,
          repetitions: 1,
          ...reviewed,
          pins: plan.pins,
          requestKey: key,
          confirmSpend: true,
        },
      });
      if (
        result.planHash === planHash &&
        result.inputHash === inputHash &&
        result.requestKey === key &&
        result.runs.length === 1 &&
        !result.excluded.length &&
        result.runs[0].cellIndex === 0
      )
        runId = result.runs[0].runId;
    } else if (pending?.capability) {
      const result = await api().runEvalJourney({
        projectId,
        body: {
          ...body,
          allowanceId,
          idempotencyKey: key,
          confirmSpend: true,
          reviewedCapability: pending.capability,
        },
      });
      if (result.suiteId === suiteId) runId = result.runId;
    }
    if (!runId) throw new Error("Run not confirmed");
    open(suiteId, runId);
    remember(null);
  }

  async function proceed() {
    if (
      lock.current ||
      refused ||
      (pending && (!valid || data.expiresAt <= Date.now()))
    )
      return;
    lock.current = true;
    setBusy(true);
    onBusy(true);
    setFailed(false);
    try {
      if (!pending) await review();
      else if (allowanceId) await run(allowanceId);
      else if (data?.status === "pending")
        await approve({ ...pending.ref, approve: true });
    } catch {
      setFailed(true);
    } finally {
      lock.current = false;
      setBusy(false);
      onBusy(false);
    }
  }

  if (refused)
    return (
      <p role="alert">
        This approval no longer matches an available run. Reopen the review to
        check the account and plan.
      </p>
    );
  return (
    <div className="space-y-2 text-sm">
      <p className="wrap-anywhere">
        Run as <strong>{account}</strong> · 1 iteration · $0 maximum
      </p>
      <p>
        This run completes the first task. MCPJam then restores the test account
        and checks the reset.
      </p>
      {allowanceId && (
        <p role="status">
          This run uses an existing $0 approval for this account and plan.
        </p>
      )}
      {failed && (
        <p role="alert">
          Couldn’t confirm the approval. Reopen the review to check the plan.
        </p>
      )}
      <Button disabled={busy || (!!pending && !data)} onClick={proceed}>
        {!pending
          ? "Review approval"
          : !data
            ? "Checking approval…"
            : allowanceId
              ? benchmark
                ? "Run Benchmark"
                : "Run Journey"
              : "Approve $0"}
      </Button>
    </div>
  );
}
