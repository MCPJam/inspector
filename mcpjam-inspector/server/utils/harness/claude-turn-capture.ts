import { z } from "zod";
import type { ClaudeInventory } from "@/shared/claude-inventory";
import { logger } from "../logger.js";
import type { ChunkWriter, StreamTurnDriver } from "../stream-turn-driver.js";
import { bearerHeader, getConvexHttpUrl } from "./harness-broker-http.js";
import { limitInventory, projectDispatch } from "./claude-dispatch.js";

const hostedSnapshot = z
  .object({
    source: z.literal("hosted"),
    partial: z.literal(true).optional(),
    attempts: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            empty: z.literal(true).optional(),
            partial: z.literal(true).optional(),
            entries: z
              .array(
                z.tuple([
                  z.enum(["inline", "deferred", "reference"]),
                  z
                    .string()
                    .min(1)
                    .refine((name) => Buffer.byteLength(name) <= 128),
                ]),
              )
              .max(256),
          })
          .strict(),
      )
      .min(1)
      .max(32),
  })
  .strict();

export class ClaudeTurnCapture {
  private inventory?: ClaudeInventory;
  private hosted?: { handle: string; runId: string };
  private refreshing = false;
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
    if (this.refreshing || this.finalized) return;
    this.refreshing = true;
    void this.refresh(driver, writer, false).finally(() => {
      this.refreshing = false;
    });
  }

  async finish(driver?: StreamTurnDriver, writer?: ChunkWriter) {
    this.finalized = true;
    if (driver && writer) await this.refresh(driver, writer, true);
  }

  private async refresh(
    driver: StreamTurnDriver,
    writer: ChunkWriter,
    final: boolean,
  ) {
    if (this.hosted) {
      try {
        const signal = AbortSignal.timeout(1500);
        const response = await fetch(
          new URL(
            "/web/harness/model-broker/claude-inventory",
            getConvexHttpUrl(),
          ),
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: bearerHeader(await this.authorization()),
            },
            body: JSON.stringify({
              ...this.hosted,
              ...this.binding,
              projectId: this.projectId,
            }),
            signal,
            redirect: "error",
          },
        );
        const parsed =
          response.ok && hostedSnapshot.safeParse(await response.json());
        if (this.finalized && !final) return;
        if (
          parsed &&
          parsed.success &&
          Buffer.byteLength(JSON.stringify(parsed.data)) <= 4096
        ) {
          this.inventory = parsed.data;
        } else if (this.inventory) {
          this.inventory = limitInventory({ ...this.inventory, partial: true });
        }
      } catch {
        if (this.finalized && !final) return;
        if (this.inventory)
          this.inventory = limitInventory({ ...this.inventory, partial: true });
        logger.warn("[harness] hosted inventory unavailable");
      }
    }
    if (this.inventory) driver.publishClaudeInventory(writer, this.inventory);
  }
}
