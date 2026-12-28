import { useCurrentLocationParts } from "@/lib/app-navigation";
import { parseProjectPath } from "@/lib/project-route";
import { useEvalsPreviewStatus } from "@/hooks/useEvalsPreview";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { previewResultOrigin } from "./preview-result-navigation";

/** Only a project member with Preview access can turn URL hints into Preview UI. */
export function useVerifiedPreviewResultOrigin({
  projectId,
  suite,
  experimentsAvailable = false,
}: {
  projectId: string | null | undefined;
  suite: { _id: string; projectId?: string };
  experimentsAvailable?: boolean;
}) {
  const location = useCurrentLocationParts();
  const candidate = previewResultOrigin(location.search, suite._id);
  const inProject =
    !!projectId &&
    suite.projectId === projectId &&
    parseProjectPath(location.pathname)?.projectId === projectId;
  const { enabled } = useEvalsPreviewStatus(
    candidate &&
      inProject &&
      import.meta.env.VITE_MCPJAM_PRIVATE_EVAL_AUTHORING === "true"
      ? projectId
      : null,
  );
  const climbs = useFeatureFlagEnabled("climbs-enabled");
  if (
    !candidate ||
    !inProject ||
    enabled !== true ||
    import.meta.env.VITE_MCPJAM_PRIVATE_EVAL_AUTHORING !== "true"
  )
    return null;
  if (
    candidate.search.startsWith("previewTab=experiments") &&
    (!experimentsAvailable || climbs !== true)
  )
    return null;
  return candidate;
}
