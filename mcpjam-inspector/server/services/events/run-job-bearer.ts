import {
  readJobCredentials,
  type JobCredentials,
  type RenewingBearer,
} from "../../utils/run-bearer.js";

/**
 * An event run's job token, from its claim, renewed by the run's own
 * checkpoints: the backend answers each checkpoint that keeps the run with a
 * fresh token, and the executor checkpoints at least every heartbeat, so the
 * token outlives the run however long it goes on. Nothing here refuses: a
 * checkpoint the backend refuses means the lease is gone, which stops the run.
 */
export interface CheckpointRenewedBearer extends RenewingBearer {
  /** Takes the token a checkpoint's answer carries, when it carries one. */
  renewFrom(answer: unknown): void;
}

export function checkpointRenewedBearer(
  credentials: JobCredentials,
): CheckpointRenewedBearer {
  let token = credentials.bearer;
  const listeners: Array<(token: string) => void> = [];
  return {
    current: () => token,
    last: () => token,
    onRenew(listener) {
      listeners.push(listener);
    },
    renewFrom(answer) {
      const renewed = readJobCredentials(answer);
      if (!renewed || renewed.bearer === token) return;
      token = renewed.bearer;
      for (const listener of listeners) listener(token);
    },
  };
}
