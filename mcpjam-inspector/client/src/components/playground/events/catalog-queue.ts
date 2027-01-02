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
  let load: Read;
  const waiters = new Set<() => void>();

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
    const loading = results.length !== entries.size;
    publish(results, loading);
    if (!loading) {
      for (const resolve of waiters) resolve();
      waiters.clear();
    }
  }

  async function run(name: string, entry: Entry) {
    // readCatalog returns errors as rows. A detached entry cannot publish its
    // result into a replacement connection, even when the name is identical.
    entry.result = await load(name);
    running--;
    if (entries.size) pump();
  }

  return {
    update(
      connections: ReadonlyMap<string, string>,
      read: Read,
      force = false,
    ) {
      load = read;
      const next = new Map<string, Entry>();
      for (const [name, connection] of connections) {
        const previous = entries.get(name);
        next.set(
          name,
          previous?.connection === connection && !(force && previous.result)
            ? previous
            : { connection, started: false },
        );
      }
      entries = next;
      pump();
    },
    clear() {
      entries.clear();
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
