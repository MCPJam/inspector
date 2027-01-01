// A tab only needs to know which old view to recheck. The server admits
// every open and renewal, including after a missed notification.
function channel() {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    return new BroadcastChannel("mcpjam:app-replacement");
  } catch {
    // Storage-partition restrictions can disable the channel. Leases still renew.
    return;
  }
}

// Share the sender with listeners in this window. BroadcastChannel excludes
// the sender, so the tab adopting a new handle never races its own renewal.
let shared: BroadcastChannel | undefined;
let listeners = 0;

export function announceReplacement(instanceId: unknown) {
  if (typeof instanceId !== "string" || !instanceId) return;
  const bus = shared ?? channel();
  if (!bus) return;
  try {
    bus.postMessage(instanceId);
  } finally {
    if (bus !== shared) bus.close();
  }
}

export function watchReplacements(check: (instanceId: string) => void) {
  const bus = (shared ??= channel());
  if (!bus) return;
  const receive = ({ data }: MessageEvent<unknown>) => {
    if (typeof data === "string") check(data);
  };
  bus.addEventListener("message", receive);
  listeners++;
  return () => {
    bus.removeEventListener("message", receive);
    if (--listeners === 0) {
      bus.close();
      shared = undefined;
    }
  };
}
