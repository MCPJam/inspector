import { MCPJAM_WEB_DEPLOYED_AT } from "@/generated/mcpjam-web-deployed-at";
import {
  CLIENT_PAGE_VERSION,
  type ClientPageStamp,
} from "@/shared/client-page-version";

/**
 * This build of the client app, as the `bundle` of a turn its own client page
 * drew: the page ships inside the app, so the app's build is what tells two
 * builds of one page version apart. It is the app's release as Sentry and
 * PostHog name a build (`<version>+<surface>`) and, on a build shipped to
 * users, the time that build ran, which keeps two deploys of one release
 * apart. The build's commit would say more, but the hosted image builds
 * without git and records it as "unknown". A build shipped to no one (local,
 * staging, a preview) has no time stamped, so its release is the closest name.
 */
export function clientAppBuild(
  deployedAt: number | null = MCPJAM_WEB_DEPLOYED_AT,
): string {
  const release = `${__APP_VERSION__}+${__BUILD_SURFACE__}`;
  return deployedAt === null ? release : `${release}@${deployedAt}`;
}

/** What each turn the app's own client page drew records: a tester's, today. */
export const CLIENT_APP_PAGE_STAMP: ClientPageStamp = {
  version: CLIENT_PAGE_VERSION,
  bundle: clientAppBuild(),
};
