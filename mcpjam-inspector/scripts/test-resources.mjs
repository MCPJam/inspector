// Only installed for test:diagnose. Keep the original callbacks so the
// target handles duplicate registrations and removals normally.
export function watchListeners(target) {
  const active = new Map();
  const originals = new Map();
  const remove = target.removeEventListener;
  for (const method of ["addEventListener", "removeEventListener"]) {
    const previous = target[method];
    originals.set(method, Object.getOwnPropertyDescriptor(target, method));
    target[method] = function (type, callback, options) {
      if (!callback || this !== target) return previous.apply(this, arguments);
      const capture =
        typeof options === "boolean" ? options : !!options?.capture;
      const key = `${type}:${capture}`;
      const entries = active.get(key) ?? new Map();
      const current = entries.get(callback);
      if (method === "removeEventListener" || current?.signal?.aborted) {
        current?.detach?.();
        entries.delete(callback);
      }
      if (
        method === "addEventListener" &&
        !entries.has(callback) &&
        !options?.signal?.aborted
      ) {
        const entry = { signal: options?.signal };
        if (options?.once) {
          // Forget the one-shot just before delivery so the callback can
          // register itself again. Keep the original callback identity.
          const forget = () => entries.delete(callback);
          previous.call(target, type, forget, {
            once: true,
            passive: true,
            capture,
            signal: entry.signal,
          });
          entry.detach = () => remove.call(target, type, forget, { capture });
        }
        let result;
        try {
          result = previous.apply(this, arguments);
        } catch (error) {
          entry.detach?.();
          throw error;
        }
        entries.set(callback, entry);
        active.set(key, entries);
        return result;
      }
      return previous.apply(this, arguments);
    };
  }
  return () => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(target, name, descriptor);
      else delete target[name];
    }
    let count = 0;
    for (const entries of active.values()) {
      for (const entry of entries.values()) {
        if (entry.detach) entry.detach();
        else if (!entry.signal?.aborted) count++;
      }
    }
    return count;
  };
}
