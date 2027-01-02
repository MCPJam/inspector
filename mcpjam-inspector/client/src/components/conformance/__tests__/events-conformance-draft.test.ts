import { describe, expect, it } from "vitest";
import { previewEventsConformanceActions } from "@mcpjam/sdk/browser";
import {
  decodeStoredProbes,
  encodeStoredProbes,
} from "@/shared/conformance-stored-probes";
import {
  buildEventsModeTargets,
  buildPreviewModeTargets,
  buildSavedEventsInput,
  extractServerDeliveryModes,
  initialModesFromInput,
  resolveCompatibleDeliveryModes,
} from "../events-conformance-draft";

describe("eventsInput persistence encoding", () => {
  it("round trips separate inputs without headers or local consent", () => {
    const trigger = {kind:"url" as const,url:"https://example.org/emit",urlBody:{token:"private-body"},headers:{Authorization:"secret-value"}};
    const checkInputs = {
      "events-delivery-signature":{ enabled:true, eventName:"order.created",trigger },
      "events-delivery-content-type":{ enabled:true,eventName:"order.shipped",arguments:{id:1} },
    };
    const stored = encodeStoredProbes({eventsInput:{checkInputs}});
    expect(JSON.stringify(stored)).not.toMatch(/secret-value|example.org|private-body/);
    expect(decodeStoredProbes({ eventsInput: {
      trigger: { kind: "url", url: "https://example.org/emit", urlBody: '{"token":"private-body"}' },
    }})).toEqual({ eventsInput: { trigger: { kind: "url" } } });
    expect(decodeStoredProbes(stored)).toMatchObject({eventsInput:{checkInputs:{
      "events-delivery-signature": {eventName:"order.created",trigger:{kind:"url"}},
      "events-delivery-content-type": {eventName:"order.shipped",arguments:{id:1}},
    }}});
  });

  it("round-trips trigger delays without custom headers or event timeouts", () => {
    const base = initialModesFromInput(false, undefined);
    const eventsInput = buildSavedEventsInput({
      profile: "draft",
      modes: {
        webhook: {
          ...base.webhook,
          enabled: true,
          eventName: "comment.created",
          argumentsJson: '{"$locale":"en","repo":"mcpjam/inspector"}',
          triggerKind: "tool",
          triggerToolName: "publish_event",
          triggerToolArgsJson: '{"text":"hello"}',
          triggerDelayMs: "250",
          replayLimit: "100",
        },
        poll: {
          ...base.poll,
          enabled: true,
          eventName: "comment.created",
          argumentsJson: "",
          triggerKind: "url",
          triggerUrl: "https://example.com/trigger",
          triggerUrlBodyJson: '{"source":"poll"}',
          triggerHeaders: [{ id: "1", key: "Authorization", value: "secret" }],
          triggerDelayMs: "500",
        },
        push: {
          ...base.push,
          enabled: false,
          eventName: "",
          argumentsJson: "",
          triggerKind: "wait",
        },
      },
    });

    expect(eventsInput.modes?.poll?.trigger).toEqual({ kind: "url", delayMs: 500 });
    const encoded = encodeStoredProbes({
      eventsInput: { ...eventsInput, publicOrigin: "https://old.example", listenPort: 4321 },
    });
    expect(encoded.eventsInput).not.toHaveProperty("publicOrigin");
    expect(encoded.eventsInput).not.toHaveProperty("listenPort");
    const legacy = decodeStoredProbes({
      eventsInput: { publicOrigin: "https://old.example", listenPort: 4321 },
    });
    expect(legacy).toMatchObject({
      eventsInput: { publicOrigin: "https://old.example", listenPort: 4321 },
    });
    expect(encoded.eventsInput?.modes?.webhook?.arguments).toBe(
      '{"$locale":"en","repo":"mcpjam/inspector"}',
    );
    expect(encoded.eventsInput?.modes?.webhook?.trigger?.delayMs).toBe(250);
    expect(encoded.eventsInput?.modes?.webhook?.replayLimit).toBe(100);
    expect(encoded.eventsInput?.modes?.poll?.trigger).not.toHaveProperty(
      "headers",
    );
    expect(encoded.eventsInput?.modes?.poll?.trigger?.delayMs).toBe(500);

    const decoded = decodeStoredProbes(encoded);
    expect(decoded).not.toBeInstanceOf(Error);
    if (!(decoded instanceof Error)) {
      expect(decoded.eventsInput).toEqual(eventsInput);
    }
  });

  it("drops old waits on read and write, keeping the delay and trigger", () => {
    const trigger = { kind: "tool" as const, toolName: "call", delayMs: 500 };
    const check = { enabled: true, eventName: "order", trigger };
    const legacy = { ...check, waitForEventMs: 100 };
    const old = {
      waitForEventMs: 60000,
      checkInputs: { "events-3": legacy },
      modes: { poll: legacy },
    };
    const wanted = { checkInputs: { "events-3": check }, modes: { poll: check } };
    expect(decodeStoredProbes({ eventsInput: old })).toEqual({ eventsInput: wanted });
    expect(encodeStoredProbes({ eventsInput: old }).eventsInput).toEqual(wanted);
  });

  it("resolves auto-selected events first so preview and execution produce identical trigger groups", () => {
    const base = initialModesFromInput(true, undefined);
    const modes = {
      ...base,
      webhook: {
        ...base.webhook,
        enabled: true,
        eventName: "",
        triggerKind: "tool" as const,
        triggerToolName: "publish_event",
        triggerDelayMs: "100",
      },
      poll: {
        ...base.poll,
        enabled: true,
        eventName: "",
        triggerKind: "tool" as const,
        triggerToolName: "publish_event",
        triggerDelayMs: "100",
      },
    };
    const catalog = [
      { name: "webhook.event", delivery: ["webhook"] },
      { name: "poll.event", delivery: ["poll"] },
    ];
    const previewTargets = buildPreviewModeTargets({
      activeModes: ["webhook", "poll"],
      modes,
      catalog,
    });
    const execResult = buildEventsModeTargets({
      activeModes: ["webhook", "poll"],
      modes,
      catalog,
    });
    expect(execResult.ok).toBe(true);
    if (!execResult.ok) return;

    const preview = previewEventsConformanceActions(
      previewTargets,
      false,
      catalog,
    );
    const execPreview = previewEventsConformanceActions(
      execResult.targets,
      false,
      catalog,
    );
    expect(preview.outgoingCallCount).toBe(2);
    expect(preview).toEqual(execPreview);
    expect(execResult.targets.webhook?.eventName).toBe("webhook.event");
    expect(execResult.targets.poll?.eventName).toBe("poll.event");
  });
});

describe("compatible delivery mode resolution", () => {
  it("extracts advertised server delivery modes from event descriptors or capability", () => {
    expect(
      extractServerDeliveryModes({
        events: [{ delivery: ["poll", "webhook"] }, { delivery: ["poll"] }],
      }),
    ).toEqual(["webhook", "poll"]);
    expect(
      extractServerDeliveryModes({
        events: [],
        support: { capability: { deliveryModes: ["poll"] } },
      }),
    ).toEqual(["poll"]);
  });

  it("intersects runtime, profile, and server modes so single-mode servers auto-select without a picker", () => {
    expect(
      resolveCompatibleDeliveryModes({
        hosted: true,
        profile: "draft",
        serverModes: ["poll", "push"],
      }),
    ).toEqual(["poll"]);

    expect(
      resolveCompatibleDeliveryModes({
        hosted: false,
        profile: "chatgpt",
        serverModes: ["webhook", "poll", "push"],
      }),
    ).toEqual(["webhook"]);

    expect(
      resolveCompatibleDeliveryModes({
        hosted: true,
        profile: "draft",
        serverModes: ["webhook", "poll"],
      }),
    ).toEqual(["webhook", "poll"]);

    expect(
      resolveCompatibleDeliveryModes({
        hosted: true,
        profile: "chatgpt",
        serverModes: ["poll"],
      }),
    ).toEqual([]);
  });
});
