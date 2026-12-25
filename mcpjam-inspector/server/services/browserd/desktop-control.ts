import type { BrowserFramesDeps } from "../../routes/web/computer-browser-frames.js";
import { randomUUID } from "node:crypto";
import { logger } from "../../utils/logger.js";
import type { BrowserPaneInputEvent } from "../../../shared/browser-pane-input.js";
import { parsePaneCommand } from "./daemon/pane-command.js";
import type { DesktopViewer } from "./desktop-viewer.js";

// One identity per authenticated frame socket. A reconnect cannot inherit a
// hold or hand back another tab's lease, even for the same signed-in user.
export class DesktopControl {
  readonly holder = randomUUID();
  private held = false;
  private closed = false;
  private pending = Promise.resolve();
  private refresh?: ReturnType<typeof setTimeout>;
  private releaseClient?: ReturnType<DesktopViewer["controlClient"]>;

  constructor(
    private viewer: DesktopViewer,
    private disconnect: () => void,
    private followTab?: (id: string) => void,
  ) {}

  private async client() {
    const grant = await this.viewer.grant("cdp");
    if (this.closed) throw new Error("Viewer disconnected");
    const client = this.viewer.controlClient(grant);
    if (this.releaseClient) this.arm(client, grant.access.refreshAt);
    return client;
  }

  private arm(client: ReturnType<DesktopViewer["controlClient"]>, at: number) {
    // Keep the last usable pass until its replacement arrives. Cleanup
    // must not depend on the refresh that just failed.
    this.releaseClient = client;
    clearTimeout(this.refresh);
    this.refresh = setTimeout(
      () => {
        void this.client().catch(() => this.fail());
      },
      Math.max(0, at - Date.now()),
    );
  }

  private fail() {
    if (this.closed) return;
    void this.close();
    this.disconnect();
  }

  async close() {
    this.closed = true;
    this.held = false;
    clearTimeout(this.refresh);
    // An acquire or an auto-acquiring navigation can still be in flight.
    await this.pending;
    const client = this.releaseClient;
    this.releaseClient = undefined;
    if (client) {
      try {
        await client.leaseAction({ action: "resume", holder: this.holder });
      } catch {
        logger.warn("[computers] Could not release desktop control");
      }
    }
  }

  async input(events: readonly BrowserPaneInputEvent[], tabId?: string) {
    const refused = {
      ok: false as const,
      status: 423,
      error: "lease_required",
    };
    if (!this.held || this.closed) return refused;
    try {
      const client = await this.client();
      if (!this.held || this.closed) return refused;
      const result = await client.sendInput({
        holder: this.holder,
        events,
        tabId,
      });
      if (!result.ok && result.status !== 409) this.fail();
      return result;
    } catch {
      this.fail();
      return refused;
    }
  }

  request(message: Record<string, unknown>) {
    if (this.closed) return Promise.resolve(null);
    const result = this.pending.then(() => this.run(message));
    this.pending = result.then(
      () => undefined,
      () => this.fail(),
    );
    return result;
  }

  private async run(message: Record<string, unknown>) {
    if (this.closed) return null;
    const { holder } = this;
    const { action, width, height, commandId } = message;
    if (action === "acquire") {
      const grant = await this.viewer.grant("cdp");
      if (this.closed) return null;
      const client = this.viewer.controlClient(grant);
      this.arm(client, grant.access.refreshAt);
      const { took, lease } = await client.leaseAction({ action, holder });
      this.held = took && lease.state === "held" && lease.holder === holder;
      if (!this.held) {
        this.releaseClient = undefined;
        clearTimeout(this.refresh);
      }
      return { took: this.held, yours: this.held, lease };
    }
    if (!this.held && action !== "state") return null;
    const client = await this.client();
    if (action === "state") {
      const state = await client.paneState({ holder });
      if (state?.activeTabId) this.followTab?.(state.activeTabId);
      return state;
    }
    if (!this.held || this.closed) return null;
    if (action === "resume" || action === "heartbeat") {
      if (action === "resume") this.held = false;
      const { took, lease } = await client.leaseAction({ action, holder });
      this.held = took && lease.state === "held" && lease.holder === holder;
      if (lease.state === "free") {
        clearTimeout(this.refresh);
        this.releaseClient = undefined;
      }
      return {
        took: action === "resume" ? lease.state === "free" : this.held,
        yours: this.held,
        lease,
      };
    }
    if (
      action === "viewport" &&
      typeof width === "number" &&
      typeof height === "number"
    )
      return client.paneViewport({ width, height, policy: "followPane" });
    if (action !== "command") return null;
    const command = parsePaneCommand(message.command);
    if (!command) return null;
    // browserd auto-acquires on pane commands for other clients. Recheck
    // ownership here, serialized with hand-back, before sending anything.
    const lease = await client.lease();
    if (this.closed || lease.state !== "held" || lease.holder !== holder) {
      this.fail();
      return null;
    }
    return client.paneCommand({
      holder,
      command,
      ...(typeof commandId === "string" ? { commandId } : {}),
    });
  }
}

type Open = NonNullable<BrowserFramesDeps["openUpstream"]>;

// A stream watches one viewport. Switch only that subscription when
// browserd reports another tab; reconnecting would give up the lease.
export function desktopFrames(
  open: Open,
  upstream: Parameters<Open>[0],
  authorize: () => Promise<boolean>,
) {
  let current = upstream.tabId;
  // Tab-local sequence numbers restart, but the reader lives for the socket.
  let seq = 0;
  let subscription: AbortController | undefined;
  const subscribe = async (tabId?: string) => {
    const reconnect = !!subscription;
    subscription?.abort();
    subscription = new AbortController();
    const signal = AbortSignal.any([upstream.signal, subscription.signal]);
    try {
      if (reconnect && !(await authorize()))
        throw new Error("Desktop unavailable");
      if (signal.aborted) return { ok: true as const };
      const result = await open({
        ...upstream,
        tabId,
        signal,
        onRefresh: () => {
          if (!signal.aborted) restart();
        },
        onFrame: (frame) => {
          if (!signal.aborted) upstream.onFrame({ ...frame, seq: ++seq });
        },
        onEnd: (reason) => {
          if (!signal.aborted) upstream.onEnd(reason);
        },
      });
      return signal.aborted ? { ok: true as const } : result;
    } catch (error) {
      if (signal.aborted) return { ok: true as const };
      throw error;
    }
  };
  function restart() {
    void subscribe(current).then(
      (result) => {
        if (!result.ok) upstream.onEnd("unavailable");
      },
      () => upstream.onEnd("unavailable"),
    );
  }
  return {
    start: () => subscribe(current),
    follow: (id: string) => {
      if (upstream.signal.aborted || id === current) return;
      current = id;
      restart();
    },
  };
}
