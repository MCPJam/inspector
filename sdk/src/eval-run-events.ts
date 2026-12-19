/**
 * One eval run's events, and the callbacks that watch them.
 *
 * A run opens one stream: an `EvalTest` run on its own, an `EvalSuite` run,
 * or a suite file. Cases run inside it emit into the same stream, so every
 * callback sees one sequence and is called from one place. Callbacks watch;
 * they never change a result.
 *
 * - `onProgress` and `onFailure` run inline when an event is emitted, as they
 *   always have. Their promises are never awaited, and each failed call is
 *   recorded.
 * - `onEvent` gets a copy of every event through one ordered queue. The run
 *   doesn't wait for it until the run ends, and then for 10 seconds at most.
 */
import { EvalBillingError } from "./eval-iteration-payment.js";
import { EvalRunStartError } from "./eval-run-credentials.js";
import type {
  EvalObserverCallback,
  EvalObserverError,
  EvalRunEvent,
  EvalRunEventBase,
  EvalRunStartEvent,
  EvalRunTermination,
} from "./eval-run-event-types.js";
import {
  EvalEventQueue,
  jsonCopy,
  scrubStrings,
} from "./eval-run-event-queue.js";
import type { EvalRunContext } from "./eval-run-start.js";
import type { SuiteFileRunProgressEvent } from "./suite-file-run/types.js";

type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * What runners emit: the stream adds `runId`, `time` and the client. The two
 * `NotStarted` events reach `onProgress` only: a case or iteration that never
 * started sends `onEvent` nothing.
 */
type EvalRunEventInput =
  | Without<EvalRunEvent, keyof EvalRunEventBase | "client">
  | { type: "caseNotStarted"; caseId: string }
  | {
      type: "iterationNotStarted";
      caseId: string;
      completed: number;
      total: number;
    };

type StampedEvent = EvalRunEventInput & EvalRunEventBase & { client?: string };

/**
 * One run's observer errors. Sealed when the run returns, so the list a
 * result carries is final: a rejection that settles later is not recorded.
 */
export class EvalObserverErrors {
  readonly errors: EvalObserverError[] = [];
  private sealed = false;

  record(
    callback: EvalObserverCallback,
    message = `${callback} callback failed`
  ): void {
    if (this.sealed) return;
    this.errors.push({ callback, message });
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
  deliver: (event: StampedEvent) => unknown;
  /** Where its failures go; by default, the run that emitted the event. */
  failed?: () => void;
};

type CaseTally = { planned: number; finished: number; interrupted: boolean };

const caseKey = (caseId: string, client: string | undefined) =>
  `${client ?? ""}\u0000${caseId}`;

/** What one run's handles share: one handle per client in a multi-client run. */
class RunState {
  readonly runId = crypto.randomUUID();
  readonly queue: EvalEventQueue<EvalRunEvent> | undefined;
  readonly cases = new Map<string, CaseTally>();
  readonly open = new Map<string, { caseId: string; client?: string }>();
  planned = 0;
  finished = 0;
  passed = 0;
  started = false;
  ended = false;

  constructor(
    readonly listeners: readonly Listener[],
    readonly errors: EvalObserverErrors,
    onEvent: ((event: EvalRunEvent) => unknown) | undefined,
    readonly redact: ((text: string) => string) | undefined
  ) {
    this.queue = onEvent
      ? new EvalEventQueue(onEvent, errors, (event) => this.copy(event))
      : undefined;
  }

  /** The copy `onEvent` receives, made as it is delivered. */
  private copy(event: EvalRunEvent): EvalRunEvent | undefined {
    let copy = jsonCopy(event);
    if (copy === undefined && event.type === "executionFinish") {
      copy = jsonCopy({ ...event, trace: undefined });
      this.errors.record(
        "onEvent",
        `The trace of attempt ${event.attempt} of iteration ${event.iterationNumber} of ${event.caseId} could not be copied; onEvent received the event without it.`
      );
    }
    if (copy === undefined)
      this.errors.record(
        "onEvent",
        `A ${event.type} event could not be copied, so onEvent did not receive it.`
      );
    return copy && this.redact ? scrubStrings(copy, this.redact) : copy;
  }

  count(event: StampedEvent): void {
    const key = "caseId" in event ? caseKey(event.caseId, event.client) : "";
    const tally = this.cases.get(key);
    if (event.type === "runStart") {
      this.started = true;
      this.planned = event.plannedIterations;
    } else if (event.type === "caseStart") {
      const { caseId, client } = event;
      this.cases.set(key, {
        planned: event.iterations,
        finished: 0,
        interrupted: false,
      });
      this.open.set(key, { caseId, ...(client ? { client } : {}) });
    } else if (event.type === "caseFinish") {
      this.open.delete(key);
    } else if (event.type === "iterationFinish") {
      this.finished += 1;
      if (event.passed) this.passed += 1;
      if (tally) {
        tally.finished += 1;
        if (event.status === "cancelled") tally.interrupted = true;
      }
    } else if (event.type === "iterationNotStarted" && tally) {
      tally.interrupted = true;
    }
  }
}

export class EvalRunEvents {
  private state: RunState;
  private client: string | undefined;

  constructor(
    listeners: readonly Listener[] = [],
    options: {
      onEvent?: (event: EvalRunEvent) => unknown;
      /** Where `onEvent` failures are recorded. */
      errors?: EvalObserverErrors;
      /** Applied to every string `onEvent` receives. */
      redact?: (text: string) => string;
    } = {}
  ) {
    this.state = new RunState(
      listeners,
      options.errors ?? new EvalObserverErrors(),
      options.onEvent,
      options.redact
    );
  }

  /** A handle that labels the case and iteration events it emits. */
  forClient(client: string): EvalRunEvents {
    const scoped = new EvalRunEvents();
    scoped.state = this.state;
    scoped.client = client;
    return scoped;
  }

  /** Whether any callback watches this stream. */
  get observed(): boolean {
    return this.state.listeners.length > 0 || this.state.queue !== undefined;
  }

  /** Whether `onEvent` watches: payloads only it reads are built only then. */
  get publishes(): boolean {
    return this.state.queue !== undefined;
  }

  /** Records a problem sending events to `onEvent`. */
  warn(message: string): void {
    this.state.errors.record("onEvent", message);
  }

  /** Sends `runStart` once: a client's run within a group's adds nothing. */
  startRun(
    surface: EvalRunStartEvent["surface"] | undefined,
    plannedCases: number,
    plannedIterations: number
  ): void {
    if (this.state.started) return;
    this.emit({
      type: "runStart",
      surface: surface ?? "sdk",
      plannedCases,
      plannedIterations,
    });
  }

  startCase(caseId: string, index: number, total: number, iterations: number) {
    this.emit({ type: "caseStart", caseId, index, total, iterations });
  }

  /** Sends `caseFinish`: completed when every planned iteration ran. */
  finishCase(caseId: string): void {
    const tally = this.state.cases.get(caseKey(caseId, this.client));
    const completed =
      tally !== undefined &&
      !tally.interrupted &&
      tally.finished === tally.planned;
    this.emit({
      type: "caseFinish",
      caseId,
      state: completed ? "completed" : "interrupted",
    });
  }

  /**
   * Delivers an event to every callback; never throws. `errors` is the
   * emitting run's: a listener without its own failure report is recorded
   * there.
   */
  emit(input: EvalRunEventInput, errors?: EvalObserverErrors): void {
    const { state, client } = this;
    try {
      // `type`, `runId` and `time` lead, for anyone reading a logged event.
      const event: StampedEvent = Object.assign(
        {
          type: input.type,
          runId: state.runId,
          time: new Date().toISOString(),
        },
        input,
        client ? { client } : {}
      );
      state.count(event);
      for (const listener of state.listeners) {
        callObserver(
          () => listener.deliver(event),
          listener.failed ?? (() => errors?.record(listener.callback))
        );
      }
      if (
        state.queue &&
        event.type !== "caseNotStarted" &&
        event.type !== "iterationNotStarted"
      )
        state.queue.push(event);
    } catch (error) {
      state.errors.record(
        "onEvent",
        `An eval event could not be sent: ${messageOf(error)}`
      );
    }
  }

  /**
   * Ends the run once: finishes any case still open, sends `runFinish`, then
   * waits up to 10 seconds for `onEvent`. A run that never started sends
   * nothing.
   */
  async finishRun(outcome: {
    aborted: boolean;
    failure?: { error: unknown };
    /** A suite file's own termination and verdict. */
    termination?: EvalRunTermination;
    passed?: boolean;
  }): Promise<void> {
    const { state } = this;
    if (!state.started || state.ended) return;
    state.ended = true;
    try {
      for (const open of [...state.open.values()])
        (open.client ? this.forClient(open.client) : this).finishCase(
          open.caseId
        );
      const termination =
        outcome.termination ?? runTermination(outcome.aborted, outcome.failure);
      const { planned, finished, passed } = state;
      this.emit({
        type: "runFinish",
        termination,
        passed:
          outcome.passed ??
          (termination === "completed" &&
            passed === planned &&
            finished === passed),
        iterations: { planned, finished, passed, failed: finished - passed },
        ...(outcome.failure && { error: messageOf(outcome.failure.error) }),
      });
    } catch (error) {
      state.errors.record(
        "onEvent",
        `The run's last event could not be sent: ${messageOf(error)}`
      );
    }
    await state.queue?.close();
  }
}

/** Runs `work` as a run of its own, and ends the run however `work` ends. */
export async function asOwnRun<T>(
  events: EvalRunEvents,
  aborted: () => boolean,
  work: () => Promise<T>
): Promise<T> {
  let failure: { error: unknown } | undefined;
  try {
    return await work();
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    await events.finishRun({ aborted: aborted(), failure });
  }
}

/** The error's text; never throws, even for a value with no text form. */
export function messageOf(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error);
  } catch {
    return "An error that has no text";
  }
}

/** How a run that returned, or threw `failure.error`, ended. */
export function runTermination(
  aborted: boolean,
  failure?: { error: unknown }
): EvalRunTermination {
  if (aborted) return "aborted";
  if (!failure) return "completed";
  return failure.error instanceof EvalBillingError ||
    failure.error instanceof EvalRunStartError
    ? "stopped"
    : "errored";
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

/** Iteration progress for `onProgress`: started or not, every one counts. */
function progressOf(
  event: StampedEvent
): { completed: number; total: number } | undefined {
  return event.type === "iterationFinish" ||
    event.type === "iterationNotStarted"
    ? event
    : undefined;
}

/** `EvalTest`'s `onProgress(completed, total)`: the case's own iterations. */
export function caseProgress(
  onProgress: (completed: number, total: number) => unknown
): Listener {
  return {
    callback: "onProgress",
    deliver: (event) => {
      const progress = progressOf(event);
      return progress
        ? onProgress(progress.completed, progress.total)
        : undefined;
    },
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
      progressOf(event) ? onProgress(++completed, total) : undefined,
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
  event: StampedEvent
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
    case "iterationNotStarted":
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
    default:
      return undefined;
  }
}
