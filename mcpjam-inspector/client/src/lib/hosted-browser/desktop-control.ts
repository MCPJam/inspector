import type { HostedBrowserLease } from "./client";
import type { BrowserSessionTransport } from "../browser-shell/use-browser-session";
import {
  decodeStateSnapshot,
  decodeSessionViewport,
  paneCommandFromStatus,
} from "@/shared/browser-pane-wire";

export class DesktopChannel {
  private next = 0;
  private pending = new Map<number, (result: unknown) => void>();

  constructor(private socket: WebSocket) {}

  receive(id: number, result: unknown) {
    if (!Number.isSafeInteger(id)) return;
    const finish = this.pending.get(id);
    if (typeof finish === "function") finish(result);
  }

  close() {
    for (const finish of this.pending.values()) finish(null);
  }

  private async request(action: string, args: object = {}) {
    if (this.socket.readyState !== WebSocket.OPEN) return null;
    const id = ++this.next;
    const result = await new Promise<unknown>((resolve) => {
      const timeout = AbortSignal.timeout(15000);
      timeout.onabort = () => {
        this.receive(id, null);
        this.socket.close();
      };
      this.pending.set(id, (value) => {
        timeout.onabort = null;
        this.pending.delete(id);
        resolve(value);
      });
      this.socket.send(
        JSON.stringify({ type: "desktop", id, action, ...args }),
      );
    });
    return result && typeof result === "object" ? result : null;
  }

  async lease(action: "acquire" | "resume" | "heartbeat") {
    const result = await this.request(action);
    if (!result || !("took" in result) || !("yours" in result))
      throw new Error("Browser disconnected. Reconnect to take control.");
    const yours = result.yours === true;
    const lease = "lease" in result ? result.lease : null;
    const state =
      lease && typeof lease === "object" && "state" in lease
        ? lease.state
        : "unknown";
    return {
      took: result.took === true,
      yours,
      lease: {
        state:
          state === "held" || state === "parked" || state === "free"
            ? state
            : "unknown",
      } satisfies HostedBrowserLease,
    };
  }

  transport: BrowserSessionTransport = {
    readState: async () => decodeStateSnapshot(await this.request("state")),
    sendCommand: async (args) => {
      const result = await this.request("command", args);
      if (!result || !("ok" in result)) return { ok: false, reason: "failed" };
      if (result.ok) return paneCommandFromStatus(200, { ...result });
      if ("reason" in result && result.reason === "page_changed")
        return { ok: false, reason: "page_changed" };
      return {
        ok: false,
        reason:
          "reason" in result && result.reason === "lease_held"
            ? "lease_held"
            : "failed",
      };
    },
    reportViewport: async (size) =>
      decodeSessionViewport(await this.request("viewport", size)),
  };
}
