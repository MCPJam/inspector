import { Info } from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@mcpjam/design-system/alert";
import { customJudgeIterationRows } from "@/components/evaluate/case-scorecard/custom-judge-iteration-rows";
import { HOSTED_CUSTOM_JUDGE_SCORER_PREFIX } from "@/shared/hosted-criterion-id";
import type { readCustomJudgeRetryRefusal } from "./custom-judge-retry-refusal";
import { customJudgeFailureCopy } from "./evaluator-library/custom-judge-failure-copy";
import type { EvalIteration } from "./types";

export function CustomJudgeRefusalNotice({
  iteration,
  refusal,
}: {
  iteration: EvalIteration;
  refusal: NonNullable<ReturnType<typeof readCustomJudgeRetryRefusal>>;
}) {
  const notices = customJudgeIterationRows(iteration).flatMap(
    ({ key, label, result }) =>
      result.state === "error" &&
      refusal.judgeIds.has(key.slice(HOSTED_CUSTOM_JUDGE_SCORER_PREFIX.length))
        ? [{ key, title: label, body: result.reason }]
        : [],
  );
  if (notices.length === 0) {
    const body = customJudgeFailureCopy(refusal.code);
    if (!body) return null;
    notices.push({ key: refusal.code, title: "Custom judges skipped", body });
  }

  return (
    <div className="space-y-2">
      {notices.map(({ key, title, body }) => (
        <Alert key={key}>
          <Info />
          <AlertTitle>{title}</AlertTitle>
          <AlertDescription className="whitespace-pre-line">
            {body}
          </AlertDescription>
        </Alert>
      ))}
    </div>
  );
}
