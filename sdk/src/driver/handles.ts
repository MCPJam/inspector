import { DriverError, DriverErrorCode } from "./errors.js";

/**
 * Objects that live in the driver while the client holds a reference to them.
 * The client sees only `{ "$handle": id }`; the kind check stops a handle for
 * one class being passed where another is expected.
 */
export class HandleTable {
  private nextId = 1;
  private readonly entries = new Map<
    string,
    { kind: string; value: unknown }
  >();

  put(kind: string, value: unknown): string {
    const id = `h${this.nextId++}`;
    this.entries.set(id, { kind, value });
    return id;
  }

  get<T>(id: string, ...kinds: string[]): T {
    const entry = this.entries.get(id);
    if (!entry) {
      throw new DriverError(
        DriverErrorCode.HandleNotFound,
        `Unknown handle "${id}"; it was never created or was already released.`
      );
    }
    if (kinds.length > 0 && !kinds.includes(entry.kind)) {
      throw new DriverError(
        DriverErrorCode.HandleNotFound,
        `Handle "${id}" is a ${entry.kind}, not a ${kinds.join(" or ")}.`
      );
    }
    return entry.value as T;
  }

  kindOf(id: string): string | undefined {
    return this.entries.get(id)?.kind;
  }

  release(id: string): boolean {
    return this.entries.delete(id);
  }

  get size(): number {
    return this.entries.size;
  }
}
