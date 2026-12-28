import { useCallback } from "react";
import { buildEvaluatePath, useAppNavigate, useCurrentLocationParts } from "@/lib/app-navigation";
import { withPreviewResultOrigin } from "../evaluate/authoring/preview-result-navigation";
import type { useVerifiedPreviewResultOrigin } from "../evaluate/authoring/use-preview-result-origin";
import type { SuiteNavigation } from "./suite-iterations-view";

export function useResultNavigation(
  suiteId: string,
  origin: ReturnType<typeof useVerifiedPreviewResultOrigin>,
  navigation: SuiteNavigation,
) {
  const navigate = useAppNavigate();
  const { search } = useCurrentLocationParts();
  return useCallback<SuiteNavigation["toRunDetail"]>(
    (...args) => {
      const [targetSuiteId, runId, iteration, options] = args;
      if (!origin || targetSuiteId !== suiteId) {
        return navigation.toRunDetail(...args);
      }
      const { replace, ...detail } = options ?? {};
      const path = buildEvaluatePath({
        type: "run-detail",
        suiteId,
        runId,
        iteration,
        ...detail,
      });
      const target = withPreviewResultOrigin(
        path,
        origin,
        "view" in detail ? search : undefined,
      );
      if (replace) navigate(target, { replace });
      else navigate(target);
    },
    [navigate, navigation, origin, search, suiteId],
  );
}
