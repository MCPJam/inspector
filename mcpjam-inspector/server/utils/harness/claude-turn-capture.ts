import {
  claudeInventorySchema,
  type ClaudeInventory,
} from "@/shared/claude-inventory";
import { logger } from "../logger.js";
import type { ChunkWriter, StreamTurnDriver } from "../stream-turn-driver.js";
import { bearerHeader, getConvexHttpUrl } from "./harness-broker-http.js";
import { limitInventory, projectDispatch } from "./claude-dispatch.js";
import { withAbort } from "./forwarding/execution-gate.js";

export class ClaudeTurnCapture {
  private inventory?: ClaudeInventory;
  private hosted?: { handle: string; runId: string };
  private refreshing = false;
  private queued = false;
  private finalized = false;

  constructor(
    readonly binding: { sessionId: string; turnId: string },
    private readonly projectId: string,
    private readonly authorization: () => Promise<string>,
  ) {}

  bindHosted(handle: string, runId: string) {
    this.hosted = { handle, runId };
  }

  observeLocal = (body: Buffer) => {
    if (this.finalized || this.inventory?.partial) return;
    try {
      const attempt = projectDispatch(
        body.toString("utf8"),
        crypto.randomUUID(),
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
    this.refreshing = true;
    void this.refresh(false).then(() => {
      this.refreshing = false;
      if (this.finalized) return;
      this.publish(driver, writer);
      if (this.queued) {
        this.queued = false;
        this.step(driver, writer);
      }
    });
  }

  async finish(driver?: StreamTurnDriver, writer?: ChunkWriter) {
    this.finalized = true;
    // Even a Stop before the driver starts can have dispatched a generation.
    if (this.hosted) await this.refresh(true);
    if (driver && writer) this.publish(driver, writer);
    return this.inventory;
  }

  private publish(driver: StreamTurnDriver, writer: ChunkWriter) {
    if (!this.inventory) return;
    try {
      driver.publishClaudeInventory(writer, this.inventory);
    } catch {
      logger.warn("[harness] inventory publication unavailable");
    }
  }

  private async refresh(final: boolean) {
    // Bound authorization and response decoding too. Cleanup runs after revoke,
    // independently of a cancelled turn and any outstanding step read.
    const signal = AbortSignal.timeout(1500);
    try {
      const parsed = await withAbort(this.read(signal), signal);
      if (!final && this.finalized) return;
      if (parsed.success && parsed.data.source === "hosted") {
        this.inventory = parsed.data;
        return;
      }
    } catch {
      if (!final && this.finalized) return;
      logger.warn("[harness] hosted inventory unavailable");
    }
    if (this.inventory) {
      this.inventory = limitInventory({ ...this.inventory, partial: true });
    }
  }

  private async read(signal: AbortSignal) {
    const authorization = bearerHeader(await this.authorization());
    signal.throwIfAborted();
    const response = await fetch(
      new URL("/web/harness/model-broker/claude-inventory", getConvexHttpUrl()),
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization },
        body: JSON.stringify({
          ...this.hosted,
          ...this.binding,
          projectId: this.projectId,
        }),
        signal,
        redirect: "error",
      },
    );
    return claudeInventorySchema.safeParse(
      response.ok ? await response.json() : null,
    );
  }
}
