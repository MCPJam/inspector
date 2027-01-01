import type { ComposerForms } from "@/components/elicitation/composer-form-store";
import type { PluginFormOperation } from "@/shared/plugin-form-services";
import {
  ownLegacyFormAnswers,
  sameLegacyFormOperation,
  type LegacyFormOperation,
} from "./legacy-form-answers";

/**
 * Observe this POST's source only. Other forms cannot keep this request alive.
 * A form answer sent for it is applied when the POST succeeds: `stop` takes
 * the POST's outcome, nothing when it succeeded, else the error.
 */
export function watchOwnedLegacyInput(
  /** The page's composer forms, where this POST's form waits. */
  forms: ComposerForms,
  operation: LegacyFormOperation | undefined,
  signal: AbortSignal,
  notify?: (pending: boolean) => void,
): (error?: unknown) => void {
  if (!operation || signal.aborted) return () => {};
  const answers: ((error?: unknown) => void)[] = [];
  const release = ownLegacyFormAnswers(({ operation: answered }) =>
    answered && sameLegacyFormOperation(answered, operation)
      ? new Promise((resolve) => answers.push(resolve))
      : undefined,
  );
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const update = () => {
    clearTimeout(timer);
    const expires = forms
      .getState()
      .forms.map((form) => form.operation)
      .filter(
        (value): value is PluginFormOperation =>
          !!value &&
          sameLegacyFormOperation(value, operation) &&
          value.expiresAt > Date.now(),
      )
      .map((value) => value.expiresAt);
    const next = !closed && !signal.aborted && expires.length > 0;
    if (next !== pending) {
      pending = next;
      notify?.(next);
    }
    if (next)
      timer = setTimeout(
        update,
        Math.max(1, Math.min(...expires) - Date.now()),
      );
  };
  const unsubscribe = forms.subscribe(update);
  const stop = (error?: unknown) => {
    if (closed) return;
    closed = true;
    release();
    for (const settle of answers) settle(error);
    unsubscribe();
    signal.removeEventListener("abort", aborted);
    clearTimeout(timer);
    if (pending) {
      pending = false;
      notify?.(false);
    }
  };
  // A stopped call withdrew its answer rather than refusing it.
  const aborted = () => stop(new DOMException(undefined, "AbortError"));
  signal.addEventListener("abort", aborted, { once: true });
  update();
  return stop;
}

/** Stops a watch with its POST's outcome; `accept` throws for a refused reply. */
export function stopWithOutcome<T>(
  request: Promise<T>,
  stop: (error?: unknown) => void,
  accept: (reply: T) => unknown,
): Promise<T> {
  return request.then(
    (reply) => {
      try {
        accept(reply);
        stop();
      } catch (error) {
        stop(error);
      }
      return reply;
    },
    (error: unknown) => {
      stop(error);
      throw error;
    },
  );
}
