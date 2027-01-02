/**
 * The two ways a CLI process can end without `main()` finishing: a signal and
 * a reader that closes the output pipe. Installed by the process entrypoint
 * only, so an embedder keeps its own process-wide handlers.
 */
import { exitInterrupted } from "./telemetry.js";

export type ExitSignal = "SIGINT" | "SIGTERM";

const SIGNAL_EXIT_CODES: Record<ExitSignal, number> = {
  SIGINT: 130,
  SIGTERM: 143,
};

export interface OutputStream {
  on(event: "error", listener: (error: NodeJS.ErrnoException) => void): unknown;
}

export interface ExitPathProcess {
  stdout: OutputStream;
  stderr: OutputStream;
  prependListener(signal: ExitSignal, listener: () => void): unknown;
  removeListener(signal: ExitSignal, listener: () => void): unknown;
  listenerCount(signal: ExitSignal): number;
  emit(signal: ExitSignal, name: ExitSignal): boolean;
  /** Sends the signal to this process again, so it dies as it would have. */
  raise(signal: ExitSignal): void;
}

function currentProcess(): ExitPathProcess {
  return Object.assign(process, {
    raise: (signal: ExitSignal) => {
      process.kill(process.pid, signal);
    },
  });
}

export function installExitPaths(
  target: ExitPathProcess = currentProcess(),
  recordInterrupted: typeof exitInterrupted = exitInterrupted,
): void {
  const listeners = new Map<ExitSignal, () => void>();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const listener = () => {
      // A command that listens for this signal stops and reports by itself.
      if (target.listenerCount(signal) > 1) return;
      void recordInterrupted(() => {
        target.removeListener(signal, listener);
        target.raise(signal);
      }, SIGNAL_EXIT_CODES[signal]);
    };
    listeners.set(signal, listener);
    // First in line, so the count still includes one-time listeners.
    target.prependListener(signal, listener);
  }

  let readerGone = false;
  const onOutputError = (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
  };
  target.stderr.on("error", onOutputError);
  target.stdout.on("error", (error) => {
    onOutputError(error);
    if (readerGone) return;
    readerGone = true;
    // A command that streams until it is stopped is stopped, as by Ctrl+C.
    // Any other command finishes and keeps its own exit code.
    if (target.listenerCount("SIGINT") > 1) target.emit("SIGINT", "SIGINT");
  });
}
