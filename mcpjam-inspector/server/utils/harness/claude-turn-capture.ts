import {
  claudeInventorySchema,
  type ClaudeInventory,
} from "@/shared/claude-inventory";
import { logger } from "../logger.js";
import type { ChunkWriter, StreamTurnDriver } from "../stream-turn-driver.js";
import { bearerHeader, getConvexHttpUrl } from "./harness-broker-http.js";
import { limitInventory, projectDispatch, type DispatchWire } from "./claude-dispatch.js";
import { withAbort } from "./forwarding/execution-gate.js";
import { CLAUDE_PROOF, type ClaudeEvidence } from "./claude-evidence.js";

type SavedTrace = Pick<StreamTurnDriver, "turnId" | "promptIndex" | "traceBaseMs">;

export class ClaudeTurnCapture {
  private inventory?: ClaudeInventory;
  private hosted?: { handle: string; runId: string };
  private refreshing?: Promise<void>;
  private settled = false;
  private queued = false;
  private finalized = false;

  constructor(
    readonly binding: { sessionId: string; turnId: string },
    private readonly projectId: string,
    private readonly authorization: () => Promise<string>,
    private readonly evidence?: ClaudeEvidence,
  ) {}

  bindHosted(handle: string, runId: string) {
    this.hosted = { handle, runId };
  }

  observeLocal = (body: Buffer, wire: DispatchWire) => {
    if (this.finalized || this.inventory?.partial) return;
    try {
      const attempt = projectDispatch(
        body.toString("utf8"),
        crypto.randomUUID(),
        wire,
      );
      if (!attempt) return;
      this.inventory = limitInventory({
        source: "local",
        attempts: [...(this.inventory?.attempts ?? []), attempt],
      });
    } catch {
      logger.warn("[harness] local inventory unavailable");
    }
  };

  step(driver: StreamTurnDriver, writer: ChunkWriter) {
    if (this.finalized) return;
    if (!this.hosted) {
      this.publish(driver, writer);
      return;
    }
    if (this.refreshing) {
      this.queued = true;
      return;
    }
    this.refreshing = this.refresh(false).then(() => {
      this.refreshing = undefined;
      if (this.finalized) return;
      this.publish(driver, writer);
      if (this.queued) {
        this.queued = false;
        this.step(driver, writer);
      }
    });
  }

  /** `stopped` is the trace a Stop saves when no driver exists yet. */
  async finish(driver?: StreamTurnDriver, writer?: ChunkWriter, stopped?: SavedTrace) {
    this.finalized = true;
    // Even a Stop before the driver starts can have dispatched a generation.
    if (this.hosted) await this.refresh(true, driver ?? stopped);
    this.settled = true;
    if (driver && writer) this.publish(driver, writer);
    if (!this.hosted) return this.inventory;
  }

  private publish(driver: StreamTurnDriver, writer: ChunkWriter) {
    if (!this.inventory || (this.hosted && !this.evidence?.current())) return;
    try {
      driver.publishClaudeInventory(writer, this.inventory);
    } catch {
      logger.warn("[harness] inventory publication unavailable");
    }
  }

  private async refresh(final: boolean, trace?: SavedTrace) {
    // Bound authorization and response decoding too. Cleanup runs after revoke,
    // independently of a cancelled turn and any outstanding step read.
    const signal = AbortSignal.timeout(1500);
    try {
      const result = await withAbort(this.read(signal), signal);
      if (!final && this.settled) return;
      if (result === "unstaged") {
        this.inventory = undefined;
        if (final) this.settled = true;
        return;
      }
      if (!result || !this.evidence?.current()) {
        this.inventory = undefined;
        this.settled = true;
        return;
      }
      if (result !== "transient") {
        this.inventory = result.inventory;
        if (final) {
          this.settled = true;
          if (trace && this.hosted) this.evidence.finish(this.hosted.handle, result.wire, trace);
        }
        return;
      }
    } catch {
      if (!final && this.settled) return;
      logger.warn("[harness] hosted inventory unavailable");
    }
    // A step started earlier, so its deadline cannot extend final cleanup.
    if (final) await this.refreshing;
    if (this.inventory) {
      this.inventory = limitInventory({ ...this.inventory, partial: true });
    }
  }

  private async read(signal: AbortSignal) {
    if (!this.hosted || !this.evidence?.current()) return;
    const authorization = bearerHeader(await this.authorization());
    signal.throwIfAborted();
    const url = new URL("/web/harness/model-broker/claude-inventory", getConvexHttpUrl());
    const proof = this.evidence.read(url.href, authorization, this.hosted.runId, this.hosted.handle);
    if (!proof) return;
    const response = await fetch(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization, [CLAUDE_PROOF]: proof },
        body: JSON.stringify({
          ...this.hosted,
          ...this.binding,
          projectId: this.projectId,
        }),
        signal,
        redirect: "error",
      },
    );
    if (response.status >= 500 || response.status === 429) return "transient";
    if (!response.ok) return;
    let wire: unknown;
    try {
      wire = await response.json();
    } catch {
      logger.warn("[harness] invalid inventory response");
      return;
    }
    if (wire === null) return "unstaged";
    const parsed = claudeInventorySchema.safeParse(wire);
    if (parsed.success && parsed.data.source === "hosted") return { wire, inventory: parsed.data };
  }
}
