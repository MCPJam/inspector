import type { ClaudeInventory } from "@/shared/claude-inventory";
import { logger } from "../logger.js";
import type { ChunkWriter, StreamTurnDriver } from "../stream-turn-driver.js";
import { limitInventory, projectDispatch } from "./claude-dispatch.js";

export class ClaudeTurnCapture {
  private inventory?: ClaudeInventory;
  private finalized = false;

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
    this.publish(driver, writer);
  }

  finish(driver?: StreamTurnDriver, writer?: ChunkWriter) {
    this.finalized = true;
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
}
