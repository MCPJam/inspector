import { useState } from "react";
import { useMutation } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@mcpjam/design-system/alert-dialog";
import { formatCriterion } from "@/shared/predicate-kinds";
import { useSuiteCapabilities } from "@/hooks/use-suite-capabilities";
import { isCiOwnedSuite } from "@/lib/evals/is-ci-owned-suite";
import { useCodeGradingGates } from "../evals/code-grading/code-grading-flags";
import { authorablePredicateKinds } from "../evals/suite-scorer-table-model";
import { SuiteEvaluatorLibrary } from "../evals/evaluator-library/suite-evaluator-library";
import { MethodCards } from "../evals/evaluator-library/evaluator-library-browse";
import type { EvaluatorMethod } from "../evals/evaluator-library/evaluator-library-types";
import { suiteGradingMode } from "../evals/evaluator-library/suite-code-evaluators";
import type { LibraryAddition } from "../evals/evaluator-library/library-catalog";
import { withJudges } from "../evals/evaluator-library/custom-judges-model";
import { withRubricChecks } from "../evals/rubric-checks-model";
import type { EvalSuite } from "../evals/types";
import {
  addFindingCheck,
  saveEvaluator,
  type FindingScope,
} from "./finding-follow-up-api";

export function FindingEvaluatorDraft({
  scope,
  suite,
  revision,
  onSaved,
  onDirtyChange,
}: {
  scope: FindingScope;
  suite: EvalSuite;
  revision: number;
  onSaved: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [base] = useState(suite);
  const expectedRevisionNumber = base.revisionNumber ?? 0;
  const { state, capabilities } = useSuiteCapabilities(base._id, revision);
  const { grading } = useCodeGradingGates(capabilities);
  const [method, setMethod] = useState<EvaluatorMethod>();
  const [pending, setPending] = useState<LibraryAddition>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const link = useMutation(addFindingCheck);
  const apply = useMutation(saveEvaluator);
  const [identity] = useState(() => ({ id: crypto.randomUUID(), version: 1 }));
  if (state === "loading") return <p>Loading evaluators…</p>;
  if (
    !capabilities?.permissions["suite.configure"] ||
    isCiOwnedSuite(suite) ||
    capabilities.ownership?.ciOwned
  )
    return (
      <p role="alert">
        You can’t edit this Benchmark here. Check your permissions or update its
        definition in CI.
      </p>
    );
  const stale =
    revision !== expectedRevisionNumber ||
    (suite.revisionNumber ?? 0) !== expectedRevisionNumber;
  const check = pending?.checks[0];
  const question = pending?.questions[0];
  const judge = pending?.judges[0];
  const code = pending?.codeEvaluators?.[0];
  const config = base.judgeConfig;
  const save = async () => {
    if (stale || saving || !pending) return;
    setSaving(true);
    try {
      if (check) {
        await link({
          ...scope,
          expectedRevisionNumber,
          check: { ...check, role: "advisory", evaluator: identity },
        });
      } else {
        await apply({
          suiteId: base._id,
          expectedRevisionNumber,
          revision: { source: "ui" },
          ...(code
            ? { codeEvaluators: [...(base.codeEvaluators ?? []), code] }
            : {}),
          ...(question
            ? {
                judgeConfig: withRubricChecks(config, {
                  questions: [
                    ...(config?.rubricChecks?.questions ?? []),
                    question,
                  ],
                }),
              }
            : {}),
          ...(judge
            ? {
                judgeConfig: withJudges(config, [
                  ...(config?.customJudges?.judges ?? []),
                  judge,
                ]),
              }
            : {}),
        });
      }
      onSaved();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };
  return (
    <>
      <SuiteEvaluatorLibrary
        predicates={base.defaultPredicates ?? []}
        judgeConfig={config}
        capabilities={capabilities}
        authorableKinds={authorablePredicateKinds(
          capabilities.scorers?.predicateKinds,
        )}
        codeEvaluators={{
          gate: grading,
          gradingMode: suiteGradingMode(base),
          scripts: base.scripts ?? undefined,
          evaluators: base.codeEvaluators ?? [],
          test: {
            projectId: scope.projectId,
            suiteId: base._id,
            network: base.grading?.network === "web" ? "web" : "none",
          },
        }}
        singleDraft={({ methods, render }) =>
          !method ? (
            <div className="overflow-y-auto p-5">
              <MethodCards methods={methods} onMethod={setMethod} />
            </div>
          ) : methods[method] !== null ? (
            <p role="alert">
              {methods[method] ??
                "This method is unavailable. Reopen the draft to choose another."}
            </p>
          ) : (
            render(method, {
              onDirtyChange,
              close: (added) => {
                if (!added) {
                  setMethod(undefined);
                  onDirtyChange(false);
                }
              },
            })
          )
        }
        onAdd={(draft) => {
          if (
            draft.checks.length +
              draft.questions.length +
              draft.judges.length +
              (draft.codeEvaluators?.length ?? 0) !==
              1 ||
            draft.codeEvaluators?.some((item) => item.role !== "advisory")
          )
            return "Choose one report-only evaluator.";
          setFailed(false);
          setPending(draft);
          return undefined;
        }}
      />
      <AlertDialog
        open={!!pending}
        onOpenChange={(open) => {
          if (!open && !saving) setPending(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Save to {base.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {check
                ? formatCriterion({ predicate: check })
                : (question?.label ?? judge?.label ?? code?.name)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="text-sm">
            This report-only evaluator applies to future runs across the
            Benchmark. It won’t change past results or add a gate.
          </p>
          <p className="text-sm text-muted-foreground">
            {check
              ? "This assertion will be linked to the finding. A later failure can reopen it."
              : "This evaluator won’t be linked to the finding. Verify the fix by reviewing traces."}
          </p>
          {stale ? (
            <p role="alert">
              The Benchmark changed. Reopen the draft to use its latest
              revision.
            </p>
          ) : failed ? (
            <p role="alert">
              Couldn’t save the evaluator. Check your access and the Benchmark
              revision before retrying.
            </p>
          ) : null}
          <AlertDialogFooter>
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => setPending(undefined)}
            >
              Keep editing
            </Button>
            <Button disabled={saving || stale} onClick={save}>
              {saving ? "Saving…" : "Save to Benchmark"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
