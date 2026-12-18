/**
 * The page a run's environment names (EFTW-128), as the eval runner receives
 * it from the launch. Kept apart from the opener so the recorder can read it
 * without loading the browser tools.
 */

/** The page a run's environment names, as the launch froze it. */
export interface EvalEnvironmentPage {
  startUrl: string;
  approvedTools?: string[];
  allowInteraction?: boolean;
}

/**
 * The page off a launch response: frozen on the run's snapshot, or beside it
 * on a fresh launch. Undefined for a run whose environment names none, and for
 * a backend that predates pages.
 */
export function environmentPageFromLaunch(
  response: unknown,
): EvalEnvironmentPage | undefined {
  const record = (response ?? {}) as {
    configSnapshot?: { environmentRef?: { page?: unknown } };
    environmentPage?: unknown;
  };
  const page = (record.configSnapshot?.environmentRef?.page ??
    record.environmentPage) as EvalEnvironmentPage | undefined;
  return typeof page?.startUrl === "string" ? page : undefined;
}
