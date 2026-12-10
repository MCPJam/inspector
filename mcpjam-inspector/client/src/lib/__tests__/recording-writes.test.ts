import { describe, expect, it, vi } from "vitest";
import { createTurnOutbox } from "../decision-receipt-outbox";
import { recordingWriteState, registerRecordingWrites } from "../recording-writes";

describe("recordingWriteState", () => {
  it("is written once the queued records are saved, and waiting while their turn isn't", async () => {
    const write = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({});
    const outbox = createTurnOutbox<number>({ write });
    registerRecordingWrites(outbox);
    outbox.add("chat-saved", 0, 1);
    expect(await recordingWriteState("chat-saved")).toBe("waiting");
    expect(await recordingWriteState("chat-saved")).toBe("written");
  });

  it("is lost once a record is dropped, and stays lost", async () => {
    const write = vi.fn().mockRejectedValueOnce(new Error("network")).mockResolvedValue({});
    const outbox = createTurnOutbox<number>({ write });
    registerRecordingWrites(outbox);
    outbox.add("chat-dropped", 0, 1);
    expect(await recordingWriteState("chat-dropped")).toBe("lost");
    outbox.add("chat-dropped", 1, 2);
    expect(await recordingWriteState("chat-dropped")).toBe("lost");
    expect(await recordingWriteState("chat-other")).toBe("written");
  });

  it("is lost when a turn is never saved and its records are given up on", async () => {
    const outbox = createTurnOutbox<number>({ write: vi.fn().mockResolvedValue(null), maxAttempts: 2 });
    registerRecordingWrites(outbox);
    outbox.add("chat-unsaved", 0, 1);
    expect(await recordingWriteState("chat-unsaved")).toBe("waiting");
    expect(await recordingWriteState("chat-unsaved")).toBe("lost");
  });
});
