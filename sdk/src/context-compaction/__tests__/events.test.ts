import { describe, expect, it } from "vitest";
import {
  CONTEXT_COMPACTION_EVENT_NAME,
  CONTEXT_COMPACTION_SPAN_NAME,
  type ContextCompactionEvent,
} from "../events.js";

describe("context compaction telemetry contracts", () => {
  it("uses the approved event fields and span label", () => {
    const event: ContextCompactionEvent = {
      event: CONTEXT_COMPACTION_EVENT_NAME,
      loop: "hosted",
      trigger: "usage",
      model: "provider/model",
      messagesCovered: 12,
      inputTokensBefore: 850,
      summaryTokens: 210,
      outcome: "success",
    };
    expect(event.event).toBe("context_compaction");
    expect(CONTEXT_COMPACTION_SPAN_NAME).toBe("Context compaction");
  });
});
