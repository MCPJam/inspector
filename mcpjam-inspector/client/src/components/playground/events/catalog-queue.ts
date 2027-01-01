import type { ServerEventCatalog } from "./PlaygroundEventsProvider";

type Read = (name: string) => Promise<ServerEventCatalog>;
type Entry = {
  connection: string;
  started: boolean;
  result?: ServerEventCatalog;
};

// A reconnect can publish a new server list before the previous reads finish.
// Keep one pool per runtime, including reads that outlive their connection.
const MAX_READS = 4;

export function createCatalogQueue(
  publish: (entries: ServerEventCatalog[], loading: boolean) => void,
) {
  let entries = new Map<string, Entry>();
  let running = 0;
  let discovering = false;
  let load: Read;
  const waiters = new Set<() => void>();
  const agents = new Set<(granted: boolean) => void>();

  function release() {
    const next = agents.values().next().value;
    if (next) {
      // Transfer the slot before discovery can claim it again.
      agents.delete(next);
      next(true);
    } else {
      running--;
    }
    if (discovering) pump();
  }

  function pump() {
    const results: ServerEventCatalog[] = [];
    for (const [name, entry] of entries) {
      if (entry.result) results.push(entry.result);
      else if (!entry.started && running < MAX_READS) {
        entry.started = true;
        running++;
        void run(name, entry);
      }
    }
    discovering = results.length !== entries.size;
    publish(results, discovering);
    if (!discovering) {
      for (const resolve of waiters) resolve();
      waiters.clear();
    }
  }

  async function run(name: string, entry: Entry) {
    // readCatalog returns errors as rows. A detached entry cannot publish its
    // result into a replacement connection, even when the name is identical.
    entry.result = await load(name);
    release();
  }

  return {
    // Agent actions need fresh data without replacing the discovery snapshot.
    async readFresh(name: string) {
      const entry = entries.get(name);
      if (!entry) return;
      if (running < MAX_READS) {
        running++;
      } else {
        const granted = await new Promise<boolean>((resolve) => {
          agents.add(resolve);
        });
        if (!granted) return;
      }
      try {
        if (entries.get(name) !== entry) return;
        const result = await load(name);
        if (entries.get(name) === entry) return result;
      } finally {
        release();
      }
    },
    update(
      connections: ReadonlyMap<string, string>,
      read: Read,
      force = false,
    ) {
      load = read;
      const next = new Map<string, Entry>();
      for (const [name, connection] of connections) {
        const previous = entries.get(name);
        if (previous?.connection === connection) {
          if (force && previous.result) {
            previous.started = false;
            delete previous.result;
          }
          next.set(name, previous);
        } else {
          next.set(name, { connection, started: false });
        }
      }
      entries = next;
      pump();
    },
    clear() {
      discovering = false;
      entries.clear();
      for (const resolve of agents) resolve(false);
      agents.clear();
      for (const resolve of waiters) resolve();
      waiters.clear();
    },
    idle() {
      return new Promise<void>((resolve) => {
        if ([...entries.values()].every((entry) => entry.result)) resolve();
        else waiters.add(resolve);
      });
    },
  };
}
