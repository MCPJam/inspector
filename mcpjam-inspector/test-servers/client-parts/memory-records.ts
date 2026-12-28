/**
 * The local server's records, in this process's memory. Hosted MCPJam keeps a
 * mock's records in its backend; this store serves the same five operations
 * to the one process that owns the fixture, starting from the seed. Test runs
 * are a hosted feature, so a run's state context is refused by name.
 */
import { jsonEqual, MockRecordRefusedError } from "@mcpjam/sdk/mocks";
import type {
  JsonObject,
  MockRecordOp,
  MockRecordOutcome,
  MockRecordStore,
  MockSeed,
} from "@mcpjam/sdk/mocks";

export function createMemoryRecordStore(seed: MockSeed = {}): MockRecordStore {
  const collections = new Map(
    Object.entries(structuredClone(seed)).map(([name, records]) => [
      name,
      new Map(Object.entries(records)),
    ]),
  );
  // Saved outcomes by operation key, so a retried write applies once.
  const applied = new Map<
    string,
    { fingerprint: string; outcome: MockRecordOutcome }
  >();
  let created = 0;

  const rowsOf = (name: string): Map<string, JsonObject> => {
    const rows = collections.get(name) ?? new Map<string, JsonObject>();
    collections.set(name, rows);
    return rows;
  };

  const run = (op: MockRecordOp): MockRecordOutcome => {
    const rows = rowsOf(op.collection);
    switch (op.op) {
      case "get": {
        const record = rows.get(op.key);
        return record
          ? {
              ok: true,
              kind: "record",
              key: op.key,
              record: structuredClone(record),
            }
          : { ok: false, code: "not_found" };
      }
      case "list": {
        const after = op.cursor?.startsWith("after:")
          ? op.cursor.slice("after:".length)
          : undefined;
        if (op.cursor !== undefined && after === undefined)
          return { ok: false, code: "invalid_cursor" };
        const matching = [...rows.entries()]
          .filter(([key]) => after === undefined || key > after)
          .filter(([, record]) =>
            Object.entries(op.where ?? {}).every(([field, value]) =>
              jsonEqual(record[field], value),
            ),
          )
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        const page = matching.slice(0, op.limit);
        return {
          ok: true,
          kind: "page",
          records: page.map(([, record]) => structuredClone(record)),
          ...(matching.length > page.length && {
            nextCursor: `after:${page[page.length - 1][0]}`,
          }),
        };
      }
      case "create": {
        // Zero-padded, so key order is the order the records were made in.
        const key = op.key ?? `r${String(++created).padStart(6, "0")}`;
        if (rows.has(key)) return { ok: false, code: "already_exists" };
        rows.set(key, structuredClone(op.value));
        return {
          ok: true,
          kind: "record",
          key,
          record: structuredClone(op.value),
        };
      }
      case "patch": {
        const record = rows.get(op.key);
        if (!record) return { ok: false, code: "not_found" };
        const next = { ...record, ...structuredClone(op.set) };
        rows.set(op.key, next);
        return {
          ok: true,
          kind: "record",
          key: op.key,
          record: structuredClone(next),
        };
      }
      case "delete":
        return rows.delete(op.key)
          ? { ok: true, kind: "deleted", key: op.key }
          : { ok: false, code: "not_found" };
    }
  };

  return {
    async execute(context, op, write) {
      if (context.scope === "run") {
        throw new MockRecordRefusedError(
          "This local fixture has no test runs. Connect to its /mcp address without a run.",
        );
      }
      const earlier = write && applied.get(write.key);
      if (write && earlier) {
        return earlier.fingerprint === write.fingerprint
          ? earlier.outcome
          : { ok: false, code: "operation_conflict" };
      }
      const outcome = run(op);
      if (write && outcome.ok && op.op !== "get" && op.op !== "list") {
        applied.set(write.key, { fingerprint: write.fingerprint, outcome });
      }
      return outcome;
    },
  };
}
