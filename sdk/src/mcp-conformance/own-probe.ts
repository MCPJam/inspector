/**
 * A check's own tool next to its group's shared one. Absent ⇒ the shared
 * tool; `null` ⇒ no tool, so the check asks for one instead of falling back.
 */
export function ownOrShared<P>(
  own: P | null | undefined,
  shared: P | undefined,
): P | undefined {
  return own === undefined ? shared : (own ?? undefined);
}

interface ProgressProbes<P> {
  progressProbe?: P;
  progressTokenFromActiveRequestProbe?: P | null;
  progressOnlyWhileInProgressProbe?: P | null;
}

/** The tool one progress check calls: its own, else the shared `progressProbe`. */
export function progressToolFor<P>(
  config: ProgressProbes<P>,
  checkId: string,
): P | undefined {
  switch (checkId) {
    case "progress-token-from-active-request":
      return ownOrShared(
        config.progressTokenFromActiveRequestProbe,
        config.progressProbe,
      );
    case "progress-only-while-in-progress":
      return ownOrShared(
        config.progressOnlyWhileInProgressProbe,
        config.progressProbe,
      );
    default:
      return config.progressProbe;
  }
}
