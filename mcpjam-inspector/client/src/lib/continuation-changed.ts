export const CONTINUATION_CHANGED_CODE = "continuation_changed";

/** A pending turn whose client or settings changed can't continue; resending starts it over. */
export class ContinuationChangedError extends Error {
  readonly code = CONTINUATION_CHANGED_CODE;
  constructor() {
    super("The client or its settings changed, so this turn can't continue. Send your message again.");
  }
}
