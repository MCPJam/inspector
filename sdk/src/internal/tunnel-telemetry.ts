// One attempt spans the whole initial handshake, including automatic retries.
type Result = "ready" | "cancelled" | "failed" | "reused";
export type TunnelStage =
  | "authorization"
  | "request"
  | "grant"
  | "bridge"
  | "relay";
export type TunnelEvent = {
  attempt_id: string;
  tunnel_surface: "ui" | "cli";
  outcome: "started" | Result | "disconnected";
  tunnel_stage?: TunnelStage;
  failure_code?: "timeout" | "failed";
};

export function relayFailureCode(error: unknown): "timeout" | "failed" {
  return error instanceof Error &&
    error.message === "Timed out connecting to the tunnel relay"
    ? "timeout"
    : "failed";
}

export class TunnelAttempt {
  private state: TunnelEvent["outcome"] | "disabled" | undefined;
  private id?: string;

  constructor(
    private readonly surface: TunnelEvent["tunnel_surface"],
    private readonly capture: (event: TunnelEvent) => void
  ) {}

  start(): void {
    if (!this.state) this.emit("started");
  }

  finish(outcome: Exclude<Result, "failed">): void {
    // Dismissing the GUI before confirmation has no corresponding start.
    if (this.state === "started" || (!this.state && outcome === "cancelled")) {
      this.emit(outcome);
    }
  }

  fail(stage: TunnelStage, code: TunnelEvent["failure_code"] = "failed"): void {
    if (this.state !== "started") return;
    this.emit("failed", { tunnel_stage: stage, failure_code: code });
  }

  disconnected(): void {
    if (this.state === "ready") this.emit("disconnected");
  }

  private emit(
    outcome: TunnelEvent["outcome"],
    fields: Pick<TunnelEvent, "tunnel_stage" | "failure_code"> = {}
  ): void {
    this.state = outcome;
    try {
      // randomUUID isn't available on insecure LAN origins.
      this.id ??= Array.from(
        crypto.getRandomValues(new Uint8Array(16)),
        (byte) => byte.toString(16).padStart(2, "0")
      ).join("");
      this.capture({
        attempt_id: this.id,
        tunnel_surface: this.surface,
        outcome,
        ...fields,
      });
    } catch {
      // If the transport throws, stop this attempt from sending partial data.
      this.state = "disabled";
    }
  }
}
