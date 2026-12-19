/**
 * One eval run's events, and the observers that watch them.
 *
 * A run opens one stream: an `EvalTest` run on its own, an `EvalSuite` run,
 * or a suite file. Cases run inside it emit into the same stream, so every
 * observer sees one sequence and is called from one place. Observers watch;
 * they never change a result. A throwing or rejecting observer is recorded as
 * an observer error, and an observer's return value is never awaited.
 */
import type { EvalRunContext } from "./eval-run-start.js";
import type { SuiteFileRunProgressEvent } from "./suite-file-run/types.js";

/** The observer callbacks a run reports failures for. */
export type EvalObserverCallback = "onProgress" | "onFailure";

export type EvalObserverError = {
  callback: EvalObserverCallback;
  message: string;
};

/** What a run emits. Suite files add their setup events. */
export type EvalRunEvent =
  | { type: "identity"; organizationId: string; projectId: string }
  | {
      type: "setup";
      stage: "connect" | "discover" | "credentials" | "lease";
      server?: string;
      model?: string;
    }
  | {
      type: "caseStart";
      caseId: string;
      index: number;
      total: number;
      iterations: number;
    }
  /** `completed` counts the case's finished iterations, of `total`. */
  | {
      type: "iterationFinish";
      caseId: string;
      completed: number;
      total: number;
    }
  | {
      type: "caseFinish";
      caseId: string;
      state: "completed" | "interrupted";
    }
  /** A suite-file case the run stopped before starting. */
  | { type: "caseNotStarted"; caseId: string };

/**
 * One run's observer errors. Sealed when the run returns, so the list a
 * result carries is final: a rejection that settles later is not recorded.
 */
export class EvalObserverErrors {
  readonly errors: EvalObserverError[] = [];
  private sealed = false;

  record(callback: EvalObserverCallback): void {
    if (this.sealed) return;
    this.errors.push({ callback, message: `${callback} callback failed` });
  }

  seal(): void {
    this.sealed = true;
  }
}

/**
 * Calls an observer, reporting a throw or a rejection to `failed`. The
 * observer's promise, if it returns one, is never awaited.
 */
export function callObserver(invoke: () => unknown, failed: () => void): void {
  try {
    const returned = invoke();
    if (typeof (returned as { then?: unknown } | null)?.then === "function") {
      void Promise.resolve(returned).catch(failed);
    }
  } catch {
    failed();
  }
}

type Listener = {
  callback: EvalObserverCallback;
  /** Calls the observer for an event it watches; returns what it returned. */
  deliver: (event: EvalRunEvent) => unknown;
  /** Where its failures go; by default, the run that emitted the event. */
  failed?: () => void;
};

export class EvalRunEvents {
  constructor(private readonly listeners: readonly Listener[] = []) {}

  /** Whether any observer watches this stream. */
  get observed(): boolean {
    return this.listeners.length > 0;
  }

  /**
   * Delivers an event to every observer, in order, before returning.
   * `errors` is the emitting run's: an observer without its own failure
   * report is recorded there.
   */
  emit(event: EvalRunEvent, errors?: EvalObserverErrors): void {
    for (const listener of this.listeners) {
      callObserver(
        () => listener.deliver(event),
        listener.failed ?? (() => errors?.record(listener.callback))
      );
    }
  }
}

const streams = new WeakMap<EvalRunContext, EvalRunEvents>();

/** Makes `events` the stream of every case that runs under `context`. */
export function bindRunEvents(
  context: EvalRunContext,
  events: EvalRunEvents
): void {
  streams.set(context, events);
}

/** The stream a suite or suite file opened for the run a case joins. */
export function eventsForRun(
  context: EvalRunContext | undefined
): EvalRunEvents | undefined {
  return context ? streams.get(context) : undefined;
}

/** `EvalTest`'s `onProgress(completed, total)`: the case's own iterations. */
export function caseProgress(
  onProgress: (completed: number, total: number) => unknown
): Listener {
  return {
    callback: "onProgress",
    deliver: (event) =>
      event.type === "iterationFinish"
        ? onProgress(event.completed, event.total)
        : undefined,
  };
}

/** `EvalSuite`'s `onProgress(completed, total)`: every case's iterations. */
export function runProgress(
  onProgress: (completed: number, total: number) => unknown,
  total: number
): Listener {
  let completed = 0;
  return {
    callback: "onProgress",
    deliver: (event) =>
      event.type === "iterationFinish"
        ? onProgress(++completed, total)
        : undefined,
  };
}

/**
 * `runSuiteFile`'s `onProgress(event)`, in the shapes it has always sent. A
 * failing observer adds one warning to the run, however often it fails.
 */
export function suiteFileProgress(
  onProgress: (event: SuiteFileRunProgressEvent) => unknown,
  warnings: string[]
): Listener {
  let warned = false;
  return {
    callback: "onProgress",
    deliver: (event) => {
      const legacy = suiteFileProgressEvent(event);
      return legacy ? onProgress(legacy) : undefined;
    },
    failed: () => {
      if (warned) return;
      warned = true;
      warnings.push("An onProgress observer failed; its failure was ignored.");
    },
  };
}

function suiteFileProgressEvent(
  event: EvalRunEvent
): SuiteFileRunProgressEvent | undefined {
  switch (event.type) {
    case "identity":
      return {
        type: "identity",
        organizationId: event.organizationId,
        projectId: event.projectId,
      };
    case "setup":
      return {
        type: "setup",
        stage: event.stage,
        ...(event.server !== undefined ? { server: event.server } : {}),
        ...(event.model !== undefined ? { model: event.model } : {}),
      };
    case "caseStart":
      return {
        type: "caseStart",
        caseId: event.caseId,
        index: event.index,
        total: event.total,
        iterations: event.iterations,
      };
    case "iterationFinish":
      return {
        type: "iteration",
        caseId: event.caseId,
        completed: event.completed,
        total: event.total,
      };
    case "caseFinish":
      return { type: "caseFinish", caseId: event.caseId, state: event.state };
    case "caseNotStarted":
      return { type: "caseFinish", caseId: event.caseId, state: "notStarted" };
  }
}
