/**
 * The client page a run drew, as a version runs can be compared by (decision
 * R1.8). An agent acts differently once its page changes, so results from
 * either side of a change are not compared. A run on the client page records
 * it twice: as `client-page:<version>` among the run's `runnerCapabilities`,
 * and on each turn trace beside `engineVersion`, which changes with every
 * commit and so can't say which page a run used. A tester's session on the
 * client page records it on each of its turn traces the same way.
 *
 * Bump it in the change that alters what the page shows an agent or which
 * tools a run offers its model. The version test
 * (`server/utils/browser-harness/__tests__/client-page-version.test.ts`)
 * fails when either changes without a bump.
 */
export const CLIENT_PAGE_VERSION = "1";

/** The run-level record of a run on the client page. */
export const CLIENT_PAGE_CAPABILITY = `client-page:${CLIENT_PAGE_VERSION}`;

/** What a turn trace drawn on the client page carries: a run's, or a tester's. */
export interface ClientPageStamp {
  version: string;
  /**
   * The build that drew the page, so two builds of one version stay apart:
   * a run's page bundle hash, or the client app's build (`clientAppBuild`).
   */
  bundle: string;
}
