/**
 * The tool calls an app makes while the harness acts in it, kept per action
 * so a step reports every call its action started, however slow.
 *
 * A call belongs to the action that was current when it arrived. Its record
 * waits for the next collection after it ends: its own action's when the
 * action waited for it, otherwise a later action's, so a call that outlives
 * its action's wait, or starts after it, is never dropped. Calls an App makes
 * from its render until the next action answer no action, so they are not
 * recorded.
 */

export interface RunningAppCall {
  name: string;
  /** How long the call had been running when it was read. */
  elapsedMs: number;
}

export interface CollectedAppCalls<T> {
  /** Records of every call that ended since the last collection, in the order they ended. */
  records: T[];
  /** How many of `records` an earlier action started. */
  earlier: number;
}

interface Running {
  action: number;
  name: string;
  startedAt: number;
  discard: boolean;
}

export class AppCallCollector<T> {
  private action = 0;
  private rendering = false;
  private begunAt = 0;
  private readonly running = new Set<Running>();
  private ended: Array<{ action: number; record: T }> = [];

  constructor(private readonly now: () => number = Date.now) {}

  /** An action starts. Records not yet collected stay for its collection. */
  begin(): void {
    this.open(false);
  }

  /** An App renders: its calls until the next action are not recorded. */
  beginRender(): void {
    this.open(true);
  }

  private open(rendering: boolean): void {
    this.action += 1;
    this.rendering = rendering;
    this.begunAt = this.now();
  }

  /** How long ago the current action began. */
  actionElapsedMs(): number {
    return this.now() - this.begunAt;
  }

  /**
   * A call arrived from the app. Call the returned function once it ends, with
   * its record, or with none when the host refused it.
   */
  start(name: string): (record?: T) => void {
    const call: Running = { action: this.action, name, startedAt: this.now(), discard: this.rendering };
    this.running.add(call);
    return (record) => {
      if (!this.running.delete(call)) return;
      if (record !== undefined && !call.discard) this.ended.push({ action: call.action, record });
    };
  }

  /** Records waiting for a collection. */
  get endedCount(): number {
    return this.ended.length;
  }

  /** Calls the current action started that are still running. */
  runningNow(): RunningAppCall[] {
    const now = this.now();
    return [...this.running]
      .filter((call) => call.action === this.action)
      .map((call) => ({ name: call.name, elapsedMs: now - call.startedAt }));
  }

  collect(): CollectedAppCalls<T> {
    const taken = this.ended;
    this.ended = [];
    return {
      records: taken.map((entry) => entry.record),
      earlier: taken.filter((entry) => entry.action !== this.action).length,
    };
  }
}
