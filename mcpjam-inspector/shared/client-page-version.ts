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

/** What a turn trace drawn on the client page carries: a run's, or a tester's. */
export interface ClientPageStamp {
  version: string;
  /**
   * The build that drew the page, so two builds of one version stay apart:
   * a run's page bundle hash, or the client app's build (`clientAppBuild`).
   */
  bundle: string;
}

/**
 * The stamp a record kept, such as an eval iteration's metadata, which its
 * turn traces then carry; absent when it kept none or a malformed one.
 */
export function readClientPageStamp(value: unknown): ClientPageStamp | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const version = "version" in value ? value.version : undefined;
  const bundle = "bundle" in value ? value.bundle : undefined;
  return typeof version === "string" && typeof bundle === "string" ? { version, bundle } : undefined;
}
