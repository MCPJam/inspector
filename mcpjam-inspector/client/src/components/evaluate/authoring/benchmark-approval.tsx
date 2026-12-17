import { useState } from "react";
import { Link } from "react-router";
import { useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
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

type Reference = { projectId: string; requestId: string };
type RequestDetails = Reference & {
  name: string;
  planHash: string;
  inputHash: string;
  limitMicros: number;
  expiresAt: number;
  coveredCosts: string[];
  allowedVariants: string[];
  requiresNarrowing: boolean;
  status:
    | "pending"
    | "active"
    | "declined"
    | "revoked"
    | "expired"
    | "exhausted";
  cells: {
    title: string;
    environmentId: string;
    repetition: number;
    reason?: string;
  }[];
};
const decide = makeFunctionReference<
  "mutation",
  Reference & { approve: boolean; approveNarrowing: boolean },
  null
>("evalRunStarts:decideBenchmarkApproval");
const reasons: Record<string, string> = {
  EVAL_COST_UNBOUNDED: "No verified cost limit",
  UNSUPPORTED_TARGET: "Target not supported",
  ENVIRONMENT_UNAVAILABLE: "Environment unavailable",
  ENVIRONMENT_NOT_ATTACHED: "Environment not attached",
  ESTIMATE_UNAVAILABLE: "Cost estimate unavailable",
  JOURNEY_ISOLATION_UNAVAILABLE: "Journey isolation unavailable",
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
          This request is unavailable. Check your project access or ask for a
          new plan.
        </p>
      ) : !data ? (
        <Skeleton className="h-48 w-full" />
      ) : (
        <Decision key={data.inputHash} plan={data} />
      )}
    </section>
  );
}

function Decision({ plan }: { plan: RequestDetails }) {
  const save = useMutation(decide);
  const [narrow, setNarrow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const excluded = plan.cells.filter((cell) => cell.reason).length;
  const cost = (plan.limitMicros / 1_000_000).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 6,
  });
  async function submit(approve: boolean) {
    setSaving(true);
    setFailed(false);
    try {
      await save({
        projectId: plan.projectId,
        requestId: plan.requestId,
        approve,
        approveNarrowing: approve && narrow,
      });
    } catch {
      setFailed(true);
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
          {plan.cells.length - excluded} of {plan.cells.length} checks included.
          Approval allows your agent to run these checks. It does not start a
          run.
        </p>
      </header>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 border-y py-4 text-sm">
        <dt className="text-muted-foreground">Estimated cost and limit</dt>
        <dd>{cost} USD</dd>
        <dt className="text-muted-foreground">Covered costs</dt>
        <dd>{plan.coveredCosts.join(", ")}</dd>
        <dt className="text-muted-foreground">Allowed variants</dt>
        <dd>{plan.allowedVariants.join(", ")}</dd>
        <dt className="text-muted-foreground">Expires</dt>
        <dd>{new Date(plan.expiresAt).toLocaleString()}</dd>
      </dl>
      <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Case</TableHead>
              <TableHead>Environment</TableHead>
              <TableHead>Repeat</TableHead>
              <TableHead>Coverage</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {plan.cells.map((cell, i) => (
              <TableRow key={i}>
                <TableCell className="whitespace-normal">
                  {cell.title}
                </TableCell>
                <TableCell className="break-all whitespace-normal">
                  {cell.environmentId}
                </TableCell>
                <TableCell>{cell.repetition}</TableCell>
                <TableCell className="whitespace-normal">
                  {cell.reason
                    ? `Excluded: ${reasons[cell.reason] ?? cell.reason}`
                    : "Included"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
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
          {failed && (
            <p role="alert">
              Could not save this decision. Reload to check the current plan.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => submit(false)}
            >
              Decline
            </Button>
            <Button
              disabled={saving || (plan.requiresNarrowing && !narrow)}
              onClick={() => submit(true)}
            >
              Approve Benchmark
            </Button>
          </div>
        </>
      ) : (
        <p role="status">
          {plan.status === "active"
            ? "Approved. No run was started."
            : `Request ${plan.status}. No further action is available.`}
        </p>
      )}
    </>
  );
}
