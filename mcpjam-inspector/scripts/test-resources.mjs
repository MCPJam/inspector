// Only installed for test:diagnose. Observe registrations without replacing
// callbacks, changing their identity or keeping a removed listener alive.
export function watchListeners(target) {
  const active = new Map();
  const originals = new Map();
  for (const method of ["addEventListener", "removeEventListener"]) {
    const previous = target[method];
    originals.set(method, Object.getOwnPropertyDescriptor(target, method));
    target[method] = function (type, callback, options) {
      const result = previous.apply(this, arguments);
      if (!callback || this !== target) return result;
      const capture =
        typeof options === "boolean" ? options : !!options?.capture;
      const key = `${type}:${capture}`;
      const entries = active.get(key) ?? new Map();
      if (method === "removeEventListener") entries.delete(callback);
      else if (!options?.once && !options?.signal?.aborted) {
        entries.set(callback, options?.signal);
        active.set(key, entries);
      }
      return result;
    };
  }
  return () => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(target, name, descriptor);
      else delete target[name];
    }
    return [...active.values()].reduce(
      (n, entries) =>
        n + [...entries.values()].filter((signal) => !signal?.aborted).length,
      0,
    );
  };
}
