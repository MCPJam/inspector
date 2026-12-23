import { toast } from "@/lib/toast";
import {
  clearEvalRunError,
  reportEvalRunError,
} from "@/components/evals/EvalRunErrorBanner";
import { getBillingErrorMessage } from "@/lib/billing-entitlements";
import { aiLaunchRefusalSentence } from "@/lib/ai-launch-problems";
import { modelTarget, modelTargetKey } from "@/lib/model-target";
import { isModelFree } from "@/shared/steps";
import type { ModelSelection } from "@mcpjam/sdk/browser";
import type { SuiteRunReviewProps } from "../suite-run-review";
import type { SharedEvalAccountSelection } from "@/lib/evals/eval-accounts";
import type { CaseRunLaunchOptions } from "../../evals/types";
import { CASE_SAVE_FAILURE_MESSAGE } from "../../evals/case-save-feedback";
import {
  beginCaseLaunch,
  finishCaseLaunch,
  type CaseLaunchTarget,
} from "./pending-case-launches";

export function caseLaunchTarget(
  target: {
    hostId: string;
    modelId?: string | null;
    modelSelection?: ModelSelection;
  },
  names: ReadonlyMap<string, string | null>,
  defaultModelId?: string,
): CaseLaunchTarget {
  const modelId = target.modelId ?? defaultModelId;
  return {
    hostId: target.hostId,
    client: names.get(target.hostId) ?? "Client",
    clientDefault: !target.modelId,
    model: modelId
      ? modelTargetKey(modelTarget(modelId, target.modelSelection))
      : "Client default",
  };
}

export function savedCaseTargets(
  props: Pick<
    SuiteRunReviewProps,
    "suite" | "cases" | "environments" | "hostNamesById"
  >,
): CaseLaunchTarget[] {
  const { suite, cases, environments = [], hostNamesById } = props;
  if (suite.environmentIds?.length)
    return suite.environmentIds.map((id) => {
      const environment = environments.find(
        (item) => item.environmentId === id,
      );
      return {
        ...caseLaunchTarget(environment ?? { hostId: "" }, hostNamesById),
        environmentId: id,
      };
    });
  return (
    suite.hostAttachments?.length
      ? suite.hostAttachments
      : [{ namedHostId: "" }]
  ).flatMap((host, targetIndex) => {
    const modelFree = isModelFree(cases[0]?.steps);
    const models = modelFree ? [] : (cases[0]?.models ?? []);
    return models.length
      ? models.map((model) => ({
          ...caseLaunchTarget(
            {
              hostId: host.namedHostId,
              modelId: model.model,
              modelSelection:
                model.selection?.source === "legacy"
                  ? undefined
                  : model.selection,
            },
            hostNamesById,
          ),
          targetIndex,
        }))
      : [
          {
            ...caseLaunchTarget(
              {
                hostId: host.namedHostId,
                modelId: modelFree ? undefined : suite.defaultConfig?.modelId,
              },
              hostNamesById,
            ),
            targetIndex,
          },
        ];
  });
}

export async function startCaseReview(
  props: Pick<
    SuiteRunReviewProps,
    "projectId" | "suite" | "cases" | "onClose" | "onStart" | "saveBeforeRun"
  >,
  targets: CaseLaunchTarget[],
  count: number,
  runAccounts: SharedEvalAccountSelection[] = [],
  modeOption: Pick<CaseRunLaunchOptions, "mode"> = {},
) {
  let id: string | undefined;
  try {
    clearEvalRunError();
    id = beginCaseLaunch(
      {
        projectId: props.projectId ?? props.suite.projectId ?? "",
        suiteId: props.suite._id,
        caseId: props.cases[0]._id,
      },
      targets,
      count,
    );
    props.onClose();
    // The run executes the persisted case, so the draft is saved before any
    // preparation; a refused save launches nothing.
    if (props.saveBeforeRun && !(await props.saveBeforeRun()))
      throw new Error(CASE_SAVE_FAILURE_MESSAGE);
    await props.onStart(props.suite, {
      iterationOverride: count,
      throwOnFailure: true,
      caseLaunchId: id,
      ...(runAccounts.length ? { runAccounts } : {}),
      ...modeOption,
    });
    finishCaseLaunch(id);
  } catch (error) {
    if (id) {
      finishCaseLaunch(id, true);
      toast.dismiss?.(id);
    }
    reportEvalRunError(
      "Couldn't start run",
      aiLaunchRefusalSentence(error) ??
        getBillingErrorMessage(error, "Try starting the run again."),
    );
  }
}
