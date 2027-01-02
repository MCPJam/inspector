/**
 * The record of one cell's traffic, and its replay.
 *
 * Every exchange with the stand-ins (backend HTTP, model, MCP server) and
 * every action request the page sends the real Inspector server goes through
 * here. Replaying serves the recorded reply and fails on a request the
 * recording does not hold (a mismatch) or one it holds that never came
 * (unused). Order between different requests is not compared: a real server
 * and browser race harmlessly. The same request repeated is matched in order.
 */
export type Exchange = {
  channel: "backend" | "mcp" | "app";
  request: string;
  status: number;
  reply: unknown;
};

/** Values a run mints afresh. Everything else must match as recorded. */
export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [
          key,
          VOLATILE_KEYS.has(key) ? "<volatile>" : canonical(item),
        ]),
    );
  if (typeof value !== "string") return value;
  return value
    .replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      "<uuid>",
    )
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");
}

/** Keys whose value is an id or a clock reading minted by this run. */
const VOLATILE_KEYS = new Set([
  "chatSessionId",
  "conversationId",
  "turnId",
  "traceId",
  "spanId",
  "messageId",
  "timestampMs",
  "startedAtMs",
  "ttfcMs",
  "endedAtMs",
  "updateId",
  "previousUpdateId",
  "hostedTaskOwnerRequestId",
  "id",
  "timestamp",
  "startedAt",
  "endedAt",
  "finishedAt",
  "createdAt",
  "lastActivityAt",
  "durationMs",
  "latencyMs",
  "startMs",
  "endMs",
]);

/** A request that does something for the person, so its count matters. */
function isAction({ channel, request }: Exchange) {
  return (
    channel === "app" ||
    request.startsWith("POST /stream ") ||
    request.includes('"method":"tools/call"')
  );
}

export class Journal {
  readonly entries: Exchange[] = [];
  readonly problems: string[] = [];
  private readonly unused: Exchange[];

  constructor(private readonly recording: Exchange[] | null) {
    this.unused = [...(recording ?? [])];
  }

  /** The reply to give: the recorded one when replaying, else `live`. */
  exchange(
    channel: Exchange["channel"],
    request: string,
    live: { status: number; reply: unknown },
  ): { status: number; reply: unknown } {
    const entry: Exchange = { channel, request, ...live };
    this.entries.push(entry);
    if (!this.recording) return live;
    // A read (handshake, listing, authorization) may be repeated as often as
    // the app likes. An action is counted: one send per recorded send.
    const same = (e: Exchange) =>
      e.channel === channel && e.request === request;
    const index = this.unused.findIndex(same);
    const recorded =
      index >= 0
        ? this.unused.splice(index, 1)[0]
        : isAction(entry)
          ? undefined
          : this.recording.find(same);
    if (!recorded) {
      this.problems.push(`Replay mismatch, unexpected ${channel}: ${request}`);
      return live;
    }
    if (!isAction(entry))
      for (let i = this.unused.length - 1; i >= 0; i--)
        if (same(this.unused[i])) this.unused.splice(i, 1);
    // The app channel is the real server's own answer: compare it. A
    // stand-in's reply is served from the recording, so altering it must show.
    if (
      recorded.status !== live.status ||
      JSON.stringify(canonical(recorded.reply)) !==
        JSON.stringify(canonical(live.reply))
    )
      this.problems.push(`Replay mismatch, ${channel} reply: ${request}`);
    return { status: recorded.status, reply: recorded.reply };
  }

  /** Everything wrong with the replay once the cell is over. */
  finish(): string[] {
    if (!this.recording) return this.problems;
    return [
      ...this.problems,
      ...this.unused.map(
        (e) => `Replay mismatch, unused ${e.channel}: ${e.request}`,
      ),
    ];
  }
}
