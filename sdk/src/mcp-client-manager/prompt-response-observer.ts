export class RawPromptResultCapture {
  private observed = false;
  private value: unknown;

  get hasResponse(): boolean {
    return this.observed;
  }

  get response(): unknown {
    return this.value;
  }

  record(response: unknown): void {
    this.value = response;
    this.observed = true;
  }
}

interface PromptRequestScope {
  capture: RawPromptResultCapture;
  requestIds: Set<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requestKey(id: string | number): string {
  return `${typeof id}:${id}`;
}

function messagesOf(message: unknown): unknown[] {
  return Array.isArray(message) ? message : [message];
}

export class PromptResponseObserver {
  private readonly active = new Map<string, PromptRequestScope[]>();
  private readonly pending = new Map<string, Map<string, PromptRequestScope>>();

  async request<T>(
    serverId: string,
    capture: RawPromptResultCapture | undefined,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (!capture) return operation();

    const scope: PromptRequestScope = { capture, requestIds: new Set() };
    const active = this.active.get(serverId) ?? [];
    active.push(scope);
    this.active.set(serverId, active);

    let response: Promise<T>;
    try {
      response = operation();
    } catch (error) {
      this.deactivate(serverId, scope);
      this.release(serverId, scope);
      throw error;
    }
    this.deactivate(serverId, scope);

    try {
      return await response;
    } finally {
      this.release(serverId, scope);
    }
  }

  observe(
    serverId: string,
    direction: "send" | "receive",
    message: unknown,
  ): void {
    for (const frame of messagesOf(message)) {
      if (!isRecord(frame)) continue;
      const id = frame.id;
      if (typeof id !== "string" && typeof id !== "number") continue;
      const key = requestKey(id);

      if (direction === "send" && frame.method === "prompts/get") {
        const active = this.active.get(serverId);
        const scope = active?.[active.length - 1];
        if (!scope) continue;
        const pending = this.pending.get(serverId) ?? new Map();
        pending.set(key, scope);
        this.pending.set(serverId, pending);
        scope.requestIds.add(key);
        continue;
      }

      if (direction !== "receive" || !Object.hasOwn(frame, "result")) continue;
      const pending = this.pending.get(serverId);
      const scope = pending?.get(key);
      if (!pending || !scope) continue;
      pending.delete(key);
      scope.requestIds.delete(key);
      scope.capture.record(frame.result);
      if (pending.size === 0) this.pending.delete(serverId);
    }
  }

  private deactivate(serverId: string, scope: PromptRequestScope): void {
    const active = this.active.get(serverId);
    if (!active) return;
    const index = active.lastIndexOf(scope);
    if (index >= 0) active.splice(index, 1);
    if (active.length === 0) this.active.delete(serverId);
  }

  private release(serverId: string, scope: PromptRequestScope): void {
    this.deactivate(serverId, scope);
    const pending = this.pending.get(serverId);
    if (!pending) return;
    for (const key of scope.requestIds) {
      if (pending.get(key) === scope) pending.delete(key);
    }
    if (pending.size === 0) this.pending.delete(serverId);
  }
}
