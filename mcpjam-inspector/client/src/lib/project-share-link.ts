import { MCPJAM_HOSTED_APP_ORIGIN } from "@/lib/oauth/constants";
import {
  buildProjectPath,
  isAppRelativeTarget,
  isProjectIdShape,
} from "@/lib/project-route";

export function buildProjectShareUrl({
  projectId,
  path,
  origin,
  hosted,
  electron,
  signedIn,
}: {
  projectId: string | null | undefined;
  path: string;
  origin: string;
  hosted: boolean;
  electron: boolean;
  signedIn: boolean;
}): string | null {
  if (!signedIn || !isProjectIdShape(projectId) || !isAppRelativeTarget(path)) {
    return null;
  }
  const shareOrigin = electron
    ? MCPJAM_HOSTED_APP_ORIGIN
    : hosted && /^https?:\/\//.test(origin)
      ? origin
      : null;
  return shareOrigin ? shareOrigin + buildProjectPath(projectId, path) : null;
}
