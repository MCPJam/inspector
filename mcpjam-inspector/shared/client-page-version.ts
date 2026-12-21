/**
 * The client page a run drew, as a version runs can be compared by (decision
 * R1.8). An agent acts differently once its page changes, so results from
 * either side of a change are not compared. A run on the client page records
 * it twice: as `client-page:<version>` among the run's `runnerCapabilities`,
 * and on each turn trace beside `engineVersion`, which changes with every
 * commit and so can't say which page a run used.
 *
 * Bump it in the change that alters what the page shows an agent or which
 * tools a run offers its model. The version test
 * (`server/utils/browser-harness/__tests__/client-page-version.test.ts`)
 * fails when either changes without a bump.
 */
export const CLIENT_PAGE_VERSION = "1";

const CLIENT_PAGE_CAPABILITY_PREFIX = "client-page:";

/** The run-level record of a run on the client page. */
export const CLIENT_PAGE_CAPABILITY = `${CLIENT_PAGE_CAPABILITY_PREFIX}${CLIENT_PAGE_VERSION}`;

/**
 * The client-page version a run's `runnerCapabilities` record, or null for a
 * run with none: one made before its surface's switch or with the switch off,
 * which drew today's page. Read here, beside the format, so the record and its
 * readers can't drift apart.
 */
export function clientPageVersionOf(
  runnerCapabilities: readonly string[] | undefined,
): string | null {
  const record = runnerCapabilities?.find((capability) =>
    capability.startsWith(CLIENT_PAGE_CAPABILITY_PREFIX),
  );
  return record?.slice(CLIENT_PAGE_CAPABILITY_PREFIX.length) || null;
}

/** What a turn trace of a run on the client page carries. */
export interface ClientPageStamp {
  version: string;
  /** The run page bundle's hash, so two builds of one version stay apart. */
  bundle: string;
}
