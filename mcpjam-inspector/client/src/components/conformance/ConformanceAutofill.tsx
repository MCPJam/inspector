import {
  createContext,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Button } from "@mcpjam/design-system/button";
import { GuestSignInMessage } from "@/components/auth/GuestSignInMessage";
import { JsonEditor } from "@/components/ui/json-editor";
import { useHostedOAuthConnections } from "@/hooks/use-hosted-oauth-connections";
import { connectionLabels } from "@/shared/oauth-connections";
import { useInspectorAuth } from "@/hooks/use-inspector-auth";
import { useIsMemberActor } from "@/hooks/use-is-member-actor";
import { useCurrentLocationParts } from "@/lib/app-navigation";
import {
  decideConformanceAutofill,
  reviewConformanceAutofill,
} from "@/lib/apis/conformance-autofill";
import type { ConformanceAutofillPreview } from "@/shared/conformance-autofill-preview";

type Project = {
  projectId: string;
  serversByName: ReadonlyMap<string, string>;
};

export const AutofillProject = createContext<
  (Project & { member?: boolean }) | null
>(null);

/** Only a project backed by MCPJam can use Autofill. Never start a run from an approval URL. */
export function ConformanceAutofillScope({
  projectId,
  serversByName,
  children,
}: Omit<Project, "projectId"> & {
  projectId?: string | null;
  children: ReactNode;
}) {
  const { search } = useCurrentLocationParts();
  const approval = new URLSearchParams(search).get("approval");
  if (!projectId)
    return approval ? (
      <p className="p-6 text-sm">
        Open this link in your MCPJam project to review the run.
      </p>
    ) : (
      children
    );
  return (
    <ProjectScope
      projectId={projectId}
      serversByName={serversByName}
      approval={approval}
    >
      {children}
    </ProjectScope>
  );
}

function ProjectScope({
  projectId,
  serversByName,
  approval,
  children,
}: Project & { approval: string | null; children: ReactNode }) {
  const member = useIsMemberActor();
  const actor = useInspectorAuth().user?.id;
  if (approval) {
    if (member === undefined) return null;
    if (!member)
      return (
        <GuestSignInMessage
          location="conformance_approval"
          message="Sign in to review this conformance run."
        />
      );
    return (
      <AgentApproval
        key={JSON.stringify([projectId, actor, approval])}
        projectId={projectId}
        planId={approval}
      />
    );
  }
  return (
    <AutofillProject.Provider
      key={actor}
      value={{ projectId, serversByName, member }}
    >
      {children}
    </AutofillProject.Provider>
  );
}

export function AutofillSummary({
  plan,
}: {
  plan: ConformanceAutofillPreview;
}) {
  const filled = plan.checks.filter(({ source }) => source === "ai").length;
  const missing = plan.checks.filter(
    ({ source }) => source === "missing",
  ).length;
  return (
    <div className="space-y-3 text-sm">
      <p>
        {filled === 1
          ? "AI filled inputs for 1 check."
          : `AI filled inputs for ${filled} checks.`}
        {missing > 0 &&
          ` ${missing} ${missing === 1 ? "check still needs" : "checks still need"} input.`}
      </p>
      <details className="rounded-lg border border-border">
        <summary className="cursor-pointer px-3 py-2 font-medium">
          Review tools and inputs
        </summary>
        <div className="max-h-64 overflow-auto border-t border-border">
          {plan.checks.map((check) => (
            <div
              key={`${check.suite}:${check.checkId}`}
              className="space-y-1 border-b border-border px-3 py-2 last:border-0"
            >
              <p className="break-words">
                {check.description || check.checkId}
              </p>
              <p className="break-all text-xs text-muted-foreground">
                {check.toolName && <code>{check.toolName} · </code>}
                {check.source === "missing"
                  ? "Needs input"
                  : check.source === "ai"
                    ? "AI Autofilled"
                    : "Existing input"}
                {check.mayWrite && " · May change data"}
              </p>
            </div>
          ))}
          <JsonEditor
            value={plan.probes}
            viewOnly
            collapsible
            defaultExpandDepth={2}
            height="100%"
            className="p-2 text-xs"
          />
        </div>
      </details>
    </div>
  );
}

function ApprovalAccount({ plan }: { plan: ConformanceAutofillPreview }) {
  const { connections } = useHostedOAuthConnections(
    plan.projectId,
    plan.serverId,
  );
  const index = connections.findIndex(
    (row) => row.connectionId === plan.connectionId,
  );
  const label = connectionLabels(connections, { withoutEmail: true })[index];
  return <strong>{label ?? plan.connectionId}</strong>;
}

/** A review is scoped to this page, never cached across projects or actors. */
function reviewRequest(projectId: string, planId: string) {
  let snapshot: ConformanceAutofillPreview | null | undefined;
  return {
    getSnapshot: () => snapshot,
    subscribe: (notify: () => void) => {
      const controller = new AbortController();
      const { signal } = controller;
      void reviewConformanceAutofill(planId, signal)
        .then((result) => {
          if (signal.aborted) return;
          snapshot =
            result.projectId === projectId && result.planId === planId
              ? result
              : null;
          notify();
        })
        .catch(() => {
          if (signal.aborted) return;
          snapshot = null;
          notify();
        });
      return () => controller.abort();
    },
  };
}

/** Agents receive only this decision. The agent must claim the exact approved plan to run. */
function AgentApproval({
  planId,
  projectId,
}: Pick<ConformanceAutofillPreview, "planId" | "projectId">) {
  const [request, setRequest] = useState(() =>
    reviewRequest(projectId, planId),
  );
  const reviewed = useSyncExternalStore(request.subscribe, request.getSnapshot);
  const [decision, setDecision] = useState<
    "approved" | "denied" | "failed" | "expired"
  >();
  const failed = reviewed === null || decision === "failed";
  const [busy, setBusy] = useState(false);
  const plan: ConformanceAutofillPreview | null | undefined =
    decision === "approved" || decision === "denied"
      ? reviewed && { ...reviewed, status: decision }
      : reviewed;
  const retry = () => {
    setDecision(undefined);
    setRequest(reviewRequest(projectId, planId));
  };

  const decide = async (approve: boolean) => {
    if (!plan || busy || plan.status !== "pending") return;
    if (plan.expiresAt <= Date.now()) {
      setDecision("expired");
      return;
    }
    setBusy(true);
    try {
      const result = await decideConformanceAutofill(plan, approve);
      if (!result.ok) throw new Error();
      setDecision(approve ? "approved" : "denied");
    } catch {
      setDecision("failed");
    } finally {
      setBusy(false);
    }
  };

  const expired =
    decision === "expired" || (plan && plan.expiresAt <= Date.now());
  return (
    <div className="h-full overflow-auto">
      <section className="mx-auto max-w-2xl space-y-4 px-8 py-6 text-sm">
        <h2 className="text-xl font-semibold">Review conformance run</h2>
        {failed ? (
          <>
            <p role="alert">
              Couldn't verify this request. Try again or ask your agent for a
              new link.
            </p>
            <Button variant="outline" onClick={retry}>
              Try again
            </Button>
          </>
        ) : !plan ? (
          <p role="status">Loading inputs…</p>
        ) : plan.status !== "pending" ? (
          <p role="status">
            {plan.status === "denied" ? "Run declined." : "Run approved."} You
            can return to your agent.
          </p>
        ) : expired ? (
          <p role="alert">
            This request expired. Ask your agent for a new link.
          </p>
        ) : (
          <>
            <p>
              Your agent wants to run checks on{" "}
              <strong>{plan.serverName}</strong>
              {plan.connectionId && (
                <>
                  {" "}
                  with <ApprovalAccount plan={plan} />
                </>
              )}
              .
            </p>
            <AutofillSummary plan={plan} />
            <p className="text-muted-foreground">{plan.warning}</p>
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void decide(false)}
              >
                Decline
              </Button>
              <Button disabled={busy} onClick={() => void decide(true)}>
                Approve run
              </Button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
