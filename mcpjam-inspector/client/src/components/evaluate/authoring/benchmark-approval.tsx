import { useState } from "react";
import { Link } from "react-router";
import { useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import type { PlatformBenchmarkPlan } from "@mcpjam/sdk/platform";
import { ArrowLeft } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import { useSoftQuery } from "@/hooks/use-soft-query";
import { buildProjectPath } from "@/lib/project-route";
import { NEW_EXPERIMENT_REQUIRED } from "@/shared/benchmark-approval";
import { BENCHMARK_TARGET_GUIDANCE } from "@/shared/journey-target-guidance";
import { PreflightNotice } from "../preflight-notice";
import {
  BenchmarkSkillReview,
  skillScopeWarning,
} from "./benchmark-skill-review";

type Reference = { projectId: string; requestId: string };
type RequestDetails = Reference & {
  verification?: {
    verificationOf: string;
    remainingMicros: number;
    limitMicros: number;
  };
  canWithdraw?: boolean;
  stale?: boolean;
  skillScope?: PlatformBenchmarkPlan["skillScope"];
  targets?: {
    control: { kind: string; serverId: string; mockVersion?: number };
    candidate: { mockVersion?: number };
  };
  inventory?: {
    name: string;
    serverId: string;
    buildId: string;
    catalogHash: string;
    allowedTools: string[];
    expiresAt: number;
  }[];
  name: string;
  planHash: string;
  inputHash: string;
  limitMicros: number;
  remainingMicros?: number;
  requiredMicros?: number;
  expiresAt: number;
  coveredCosts: string[];
  allowedVariants: string[];
  requiresNarrowing: boolean;
  status:
    | "stale"
    | "pending"
    | "active"
    | "declined"
    | "revoked"
    | "expired"
    | "exhausted";
  cells: {
    title?: string;
    journeyRevision?: number;
    testAccount?: string;
    environmentName?: string;
    environmentRevision?: number;
    judgeModel?: string;
    mock?: { version: number };
    maximumMicros?: number | null;
    environmentId: string;
    repetition: number;
    reason?: string;
  }[];
};
const withdraw = makeFunctionReference<"mutation", Reference, null>(
  "evalRunStarts:withdrawBenchmarkApproval",
);
const decide = makeFunctionReference<
  "mutation",
  Reference & { approve: boolean; approveNarrowing: boolean },
  null
>("evalRunStarts:decideBenchmarkApproval");
const reasons: Record<string, string> = {
  ENVIRONMENT_REQUIRED: "Choose an environment before running",
  UNSUPPORTED_BENCHMARK: "This Benchmark cannot run here",
  UNSUPPORTED_PROVIDER_PATH: "No supported provider for this check",
  JOURNEY_UNSUPPORTED_LAUNCH: "This Journey cannot run in this environment",
  JOURNEY_STALE_PIN: "The saved Journey has changed. Request a new plan.",
  EVAL_COST_UNBOUNDED: "No verified cost limit",
  UNSUPPORTED_TARGET: "Target not supported",
  ENVIRONMENT_UNAVAILABLE: "Environment unavailable",
  ENVIRONMENT_NOT_ATTACHED: "Environment not attached",
  ESTIMATE_UNAVAILABLE: "Cost estimate unavailable",
  JOURNEY_ISOLATION_UNAVAILABLE: "Can’t isolate this run",
  JOURNEY_ISOLATION_BUSY: "Environment busy. Wait for the other run to finish.",
};

const decisionLabels = {
  active: "Approved. No run was started.",
  declined: "Request declined.",
  revoked: "Approval withdrawn.",
  expired: "This request expired. Ask for a new plan to continue.",
  exhausted: "The approved budget is fully spent or reserved.",
  stale: "The reviewed plan has changed.",
};

export function BenchmarkApproval(ref: Reference) {
  const { projectId, requestId } = ref;
  const { data, error } = useSoftQuery<RequestDetails>(
    "evalRunStarts:reviewBenchmarkApproval",
    requestId ? { projectId, requestId } : "skip",
  );
  return (
    <section className="mx-auto w-full max-w-3xl space-y-5 px-6 py-6">
      <Button variant="ghost" size="sm" asChild>
        <Link
          to={buildProjectPath(projectId, "/evaluate/preview?tab=benchmarks")}
        >
          <ArrowLeft />
          Benchmarks
        </Link>
      </Button>
      {!requestId ||
      error ||
      (data &&
        (data.projectId !== projectId || data.requestId !== requestId)) ? (
        <p role="alert">
          Couldn't open this Benchmark request. Check your project access or ask
          for a new plan.
        </p>
      ) : !data ? (
        <Skeleton className="h-48 w-full" />
      ) : (
        <Decision key={data.requestId} plan={data} />
      )}
    </section>
  );
}

function Decision({ plan }: { plan: RequestDetails }) {
  const save = useMutation(decide);
  const revoke = useMutation(withdraw);
  const [narrow, setNarrow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [decisionError, setDecisionError] = useState<string>();
  const excluded = plan.cells.filter((cell) => cell.reason).length;
  const skillWarning = skillScopeWarning(plan.skillScope);
  const staleSkills =
    plan.skillScope !== undefined && (plan.stale || plan.status === "stale");
  const pair = Boolean(plan.targets || plan.inventory?.length);
  const remaining = plan.remainingMicros ?? plan.verification?.remainingMicros;
  const unsupportedAccount = plan.cells.some((cell) => cell.testAccount !== undefined) &&
    (plan.cells.length !== 1 || !plan.cells[0].testAccount?.trim() ||
      plan.cells[0].maximumMicros !== 0 || plan.cells[0].repetition !== 1 ||
      !!plan.cells[0].judgeModel || !!plan.cells[0].mock || !!excluded ||
      plan.requiredMicros !== 0 || plan.limitMicros !== 0 || plan.stale ||
      plan.requiresNarrowing || pair || !!plan.verification || !!plan.skillScope);
  const unavailable =
    (pair || plan.verification) &&
    (remaining == null ||
      plan.requiredMicros == null ||
      plan.requiredMicros > remaining);
  const usd = (micros: number) =>
    (micros / 1_000_000).toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 6,
    });
  async function submit(approve: boolean | "withdraw") {
    setSaving(true);
    setDecisionError(undefined);
    try {
      if (approve === "withdraw") {
        await revoke({ projectId: plan.projectId, requestId: plan.requestId });
        return;
      }
      await save({
        projectId: plan.projectId,
        requestId: plan.requestId,
        approve,
        approveNarrowing: approve && narrow,
      });
    } catch (error) {
      const code =
        approve === true && pair && error instanceof ConvexError
          ? error.data?.code
          : undefined;
      if (code === "EVAL_PAIR_ACTIVE") {
        setDecisionError(
          "Wait for the active Experiment to finish or stop it, then approve the next pair.",
        );
      } else if (code === "EVAL_PAIR_NEW_EXPERIMENT") {
        setDecisionError(NEW_EXPERIMENT_REQUIRED);
      } else {
        setDecisionError(
          "Could not save this decision. Reload to check the current plan.",
        );
      }
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          Review Benchmark request
        </h1>
        <p className="break-words font-medium">{plan.name}</p>
        <p className="text-sm text-muted-foreground">
          {plan.stale || staleSkills ? (
            "These inputs no longer match the reviewed plan. Request a new plan before running."
          ) : (
            <>
              {plan.cells.length - excluded} of {plan.cells.length} checks
              included. Approval does not start a run or renew the budget.
            </>
          )}
        </p>
      </header>
      {plan.verification && (
        <section className="space-y-1 text-sm">
          <h2 className="font-medium">Verification only</h2>
          <p>
            Approval does not add funds or extend the expiry. Withdrawing stops
            future runs under the whole budget.
          </p>
          <Link
            className="underline"
            to={buildProjectPath(
              plan.projectId,
              "/evaluate/preview?tab=benchmarks&approval=" +
                encodeURIComponent(plan.verification.verificationOf),
            )}
          >
            Review original approval
          </Link>
        </section>
      )}
      {pair && (
        <p className="text-sm">
          Control and change share the original Benchmark budget. Approval does
          not add funds or extend the expiry.
        </p>
      )}
      <dl className="grid gap-x-6 gap-y-1 border-y py-4 text-sm sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-y-2">
        <dt className="text-muted-foreground">
          {pair || plan.verification
            ? "Original maximum"
            : plan.canWithdraw ||
          plan.status === "active" ||
          plan.status === "revoked"
            ? "Approved maximum"
            : "Requested maximum"}
        </dt>
        <dd className="break-words">
          {usd(plan.verification?.limitMicros ?? plan.limitMicros)} USD across all included work
        </dd>
        {remaining != null && (
          <>
            <dt className="text-muted-foreground">Remaining funds</dt>
            <dd>{usd(remaining)}</dd>
          </>
        )}
        {plan.requiredMicros != null && (
          <>
            <dt className="text-muted-foreground">
              {pair ? "Both runs combined" : "Maximum for this plan"}
            </dt>
            <dd>{usd(plan.requiredMicros)}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Included work</dt>
        <dd>{plan.coveredCosts.join(", ")}</dd>
        <dt className="text-muted-foreground">Run types</dt>
        <dd>{plan.allowedVariants.join(", ")}</dd>
        <dt className="text-muted-foreground">Expires</dt>
        <dd>{new Date(plan.expiresAt).toLocaleString()}</dd>
      </dl>
      {plan.inventory?.length === 2 && (
        <section className="space-y-3">
          <h2 className="font-medium">Read-only Experiment</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {plan.inventory.map((target, index) => (
              <div
                key={target.serverId}
                className="min-w-0 space-y-2 rounded-lg border p-4 text-sm"
              >
                <h3 className="break-words font-medium">
                  {index === 0 ? "Control" : "Candidate"}: {target.name}
                </h3>
                <p className="break-all">Build: {target.buildId}</p>
                <p className="break-words">
                  Allowed tools: {target.allowedTools.join(", ")}
                </p>
                <p>Expires {new Date(target.expiresAt).toLocaleString()}</p>
                <p className="break-all font-mono text-xs text-muted-foreground">
                  Server: {target.serverId}
                  <br />
                  Catalog: {target.catalogHash}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}
      {plan.targets?.control.kind === "mock" && (
        <section className="space-y-1 text-sm">
          <h2 className="font-medium">Pinned mock Experiment</h2>
          <p>
            Control v{plan.targets.control.mockVersion} · Candidate v
            {plan.targets.candidate.mockVersion}
          </p>
          <p className="break-all text-muted-foreground">
            Server: {plan.targets.control.serverId}
          </p>
        </section>
      )}
      {decisionError && <p role="alert">{decisionError}</p>}
      {!plan.stale && !staleSkills && plan.cells.some(({ reason }) =>
        reason === "JOURNEY_ISOLATION_UNAVAILABLE" || reason === "UNSUPPORTED_TARGET"
      ) && (
        <p className="text-sm">{BENCHMARK_TARGET_GUIDANCE}</p>
      )}
      {!plan.stale && !staleSkills && (
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  {plan.cells.some((cell) => cell.journeyRevision != null)
                    ? "Journey or case"
                    : "Case"}
                </TableHead>
                <TableHead>Environment</TableHead>
                <TableHead>Repeat</TableHead>
                <TableHead>Coverage</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {plan.cells.map((cell, i) => (
                <TableRow key={i}>
                  <TableCell className="whitespace-normal">
                    {cell.title || "Untitled case"}
                    <p className="text-xs text-muted-foreground">
                      {cell.journeyRevision != null
                        ? "Journey · revision " + cell.journeyRevision
                        : "Case"}
                    </p>
                    {cell.judgeModel && (
                      <p className="text-xs text-muted-foreground">
                        Judge: {cell.judgeModel}
                      </p>
                    )}
                    {cell.testAccount && !unsupportedAccount && (
                      <div className="wrap-anywhere">
                        Run as {cell.testAccount} · MCPJam restores the account after the run.
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="break-words whitespace-normal">
                    {cell.environmentName || cell.environmentId}
                    {cell.environmentRevision != null && (
                      <p className="text-xs text-muted-foreground">
                        Revision {cell.environmentRevision}
                      </p>
                    )}
                    {cell.mock && (
                      <p className="text-xs text-muted-foreground">
                        Mock v{cell.mock.version}
                      </p>
                    )}
                  </TableCell>
                  <TableCell>{cell.repetition}</TableCell>
                  <TableCell className="whitespace-normal">
                    {cell.reason
                      ? `Excluded: ${reasons[cell.reason] ?? "Check unavailable. Review the Benchmark plan."}`
                      : cell.maximumMicros != null
                        ? usd(cell.maximumMicros) + " per run"
                        : "Included"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {skillWarning ? (
        <PreflightNotice>{skillWarning}</PreflightNotice>
      ) : plan.skillScope ? (
        <BenchmarkSkillReview scope={plan.skillScope} stale={staleSkills} />
      ) : null}
      <details className="text-sm text-muted-foreground">
        <summary className="cursor-pointer">Plan identifiers</summary>
        <p className="break-all">Plan: {plan.planHash}</p>
        <p className="break-all">Inputs: {plan.inputHash}</p>
      </details>
      {plan.status === "pending" ? (
        <>
          {plan.requiresNarrowing && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={narrow}
                onCheckedChange={(v) => setNarrow(v === true)}
                disabled={saving}
              />
              I agree to exclude the checks listed above.
            </label>
          )}

          {unsupportedAccount && (
            <p role="alert">Can’t verify this test account plan. Request a new plan for one Journey and one environment.</p>
          )}
          {unavailable && (
            <p role="alert">
              The remaining budget cannot cover this plan. Check the original
              approval before continuing.
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => submit(false)}
            >
              Decline
            </Button>
            <Button
              disabled={
                saving ||
                !!unsupportedAccount ||
                unavailable ||
                staleSkills ||
                !!skillWarning ||
                (plan.requiresNarrowing && !narrow)
              }
              onClick={() => submit(true)}
            >
              {plan.verification
                ? "Approve verification"
                : pair
                  ? "Approve control and change"
                  : "Approve Benchmark"}
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status">{decisionLabels[plan.status]}</p>
          {(plan.canWithdraw ?? plan.status === "active") && (
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => submit("withdraw")}
            >
              Withdraw approval
            </Button>
          )}
        </div>
      )}
    </>
  );
}
