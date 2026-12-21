/**
 * How reports name the client page a run used (HARN-266, acceptance
 * criterion 7): "Every run records its client-page version, and reports never
 * mix results from both sides of a switch without saying so."
 *
 * An agent acts differently once its page changes, so a run page names the
 * version its runs used, and a comparison whose sides used different pages
 * says so beside its numbers. A run with no record used the original page and
 * gets no label, so every report of such runs reads as it always has.
 */
import { clientPageVersionOf } from "@/shared/client-page-version";

/** The client-page version a run recorded, or null for the original page. */
export type RunClientPage = string | null;

/** Any run document that carries the record: an eval run or a swarm's goal run. */
export interface RecordedRun {
  runnerCapabilities?: readonly string[];
}

/** What a label's tooltip says, wherever a run's page is named. */
export const CLIENT_PAGE_HINT =
  "The client page agents used in this run. Compare it with runs on the same page.";

export function runClientPage(run: RecordedRun): RunClientPage {
  return clientPageVersionOf(run.runnerCapabilities);
}

/** Each run's page by id, from whichever records the caller holds. */
export function runClientPages(
  runs: Iterable<(RecordedRun & { _id: string }) | null | undefined>,
): ReadonlyMap<string, RunClientPage> {
  const pages = new Map<string, RunClientPage>();
  for (const run of runs) if (run) pages.set(run._id, runClientPage(run));
  return pages;
}

export function clientPageLabel(version: string): string {
  return `Client page v${version}`;
}

/**
 * One label per client-page version among runs shown together. A version all
 * of them used gets its bare label; one only some used names them through
 * `scope`, which is how a report that mixes pages says so.
 */
export function clientPageLabels<T>(
  runs: readonly T[],
  pageOf: (run: T) => RunClientPage,
  scope: (covered: readonly T[]) => string,
): string[] {
  const byVersion = new Map<string, T[]>();
  for (const run of runs) {
    const version = pageOf(run);
    if (version !== null) {
      byVersion.set(version, [...(byVersion.get(version) ?? []), run]);
    }
  }
  return [...byVersion].map(([version, covered]) =>
    covered.length === runs.length
      ? clientPageLabel(version)
      : `${clientPageLabel(version)} on ${scope(covered)}`,
  );
}

/** One side of a comparison: what the note calls it, and each of its runs' pages. */
export interface ComparisonSide {
  name: string;
  pages: readonly RunClientPage[];
}

/**
 * The note beside a comparison of `before` with `after`, naming each side's
 * page, or null when both used the same pages and the comparison stands as it
 * always has.
 */
export function clientPageComparisonNote(
  before: ComparisonSide,
  after: ComparisonSide,
): string | null {
  const earlier = new Set(before.pages);
  const later = new Set(after.pages);
  if (earlier.size === 0 || later.size === 0) return null;
  if (
    earlier.size === later.size &&
    [...earlier].every((page) => later.has(page))
  ) {
    return null;
  }
  const name = before.name.charAt(0).toUpperCase() + before.name.slice(1);
  return `${name} used ${sideName(earlier)} and ${after.name} used ${sideName(later)}. Some of these changes can come from the page.`;
}

function sideName(pages: ReadonlySet<RunClientPage>): string {
  const [page, ...others] = pages;
  if (others.length > 0) return "more than one page";
  return page ? `client page v${page}` : "the original page";
}
