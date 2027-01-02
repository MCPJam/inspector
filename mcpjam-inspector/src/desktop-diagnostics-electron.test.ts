import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const sdk = vi.hoisted(() => ({
  enabled: true,
  processors: [] as any[],
  scopeProcessor: undefined as any,
  context: {} as any,
  capture: vi.fn(),
  user: { email: "secret" } as { id?: string; email?: string },
}));
vi.mock("@sentry/electron/main", () => ({
  setContext: (_name: string, context: any) => {
    sdk.context = context;
  },
  setTag: vi.fn(),
  getClient: () => ({ getOptions: () => ({ enabled: sdk.enabled }) }),
  addEventProcessor: (fn: any) => sdk.processors.push(fn),
  withScope: (fn: any) =>
    fn({
      addEventProcessor: (processor: any) => {
        sdk.scopeProcessor = processor;
      },
    }),
  captureEvent: (event: any) =>
    sdk.capture(
      sdk.scopeProcessor({
        ...event,
        user: sdk.user,
        request: { url: "secret" },
        extra: { token: "secret" },
        breadcrumbs: [{ message: "secret" }],
      }),
    ),
}));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    app: Object.assign(new EventEmitter(), { getVersion: () => "1.2.3" }),
    ipcMain: new EventEmitter(),
  };
});
import { app, ipcMain } from "electron";
import { installDesktopDiagnostics } from "./desktop-diagnostics-electron";
const exit = {
  type: "Utility",
  serviceName: "proxy_resolver.mojom.ProxyResolverFactory",
  reason: "killed",
  exitCode: 9,
};
beforeEach(() => {
  vi.useFakeTimers();
  sdk.enabled = true;
  sdk.capture.mockClear();
  sdk.processors = [];
  sdk.user = { email: "secret" };
});
afterEach(() => {
  app.removeAllListeners();
  ipcMain.removeAllListeners();
  vi.useRealTimers();
});
function setup(onStartup?: (value: unknown) => void) {
  const integration = installDesktopDiagnostics();
  const frame = { url: "http://localhost:6274/" };
  const contents = Object.assign(new EventEmitter(), { mainFrame: frame });
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
  });
  integration.bind(window as any, frame.url, onStartup);
  const send = (event: any, data: any) =>
    ipcMain.emit("desktop:diagnostic", event, data);
  const sender = { sender: contents, senderFrame: frame };
  return { contents, frame, sender, send };
}
it("accepts only trusted main-frame telemetry and rate-limits messages", () => {
  const { sender, send, frame } = setup();
  const data = { kind: "auth", phase: "state", auth: "signed_in" };
  send({ ...sender, sender: {} }, data);
  send({ ...sender, senderFrame: { url: frame.url } }, data);
  frame.url = "https://untrusted.test/";
  send(sender, data);
  expect(sdk.context.activity).toHaveLength(0);
  frame.url = "http://localhost:6274/";
  send(sender, data);
  expect(sdk.context.auth).toBe("signed_in");
  for (let i = 0; i < 150; i++) send(sender, { ...data, auth: "guest" });
  send(sender, data);
  expect(sdk.context.auth).toBe("guest");
});
it("reports allowlisted follow-up and correlates native context", () => {
  const { sender, send, contents } = setup();
  send(sender, { kind: "oauth_callback", phase: "start" });
  app.emit("child-process-gone", {}, exit);
  const native = {
    event_id: "native",
    platform: "native",
    contexts: {
      desktop_diagnostics: sdk.context,
      electron: { details: exit },
    },
  };
  sdk.processors[0](native);
  contents.emit("did-navigate"); // A reload is not a renderer death.
  send(sender, { kind: "connect", phase: "success" });
  vi.advanceTimersByTime(60000);
  expect(sdk.capture).toHaveBeenCalledTimes(1);
  const event = sdk.capture.mock.calls[0][0];
  expect(event.level).toBe("info");
  expect(event.contexts.desktop_diagnostics).toMatchObject({
    native_event_ids: ["native"],
    renderer_exits: 0,
    outcome: "connection_succeeded_afterward",
    main_version: "1.2.3",
  });
  expect(JSON.stringify(event)).not.toContain("secret");
});
it("preserves previous-run context and ignores disabled transport", () => {
  setup();
  sdk.enabled = false;
  const event = {
    platform: "native",
    contexts: { desktop_diagnostics: { run_id: "previous", auth: "guest" } },
  };
  expect(sdk.processors[0](event).contexts.desktop_diagnostics).toEqual({
    run_id: "previous",
    auth: "guest",
  });
  app.emit("child-process-gone", {}, exit);
  app.emit("will-quit");
  expect(sdk.capture).not.toHaveBeenCalled();
});

it("keeps only the opaque ID in the privacy-filtered observation", () => {
  setup();
  sdk.user = { id: "user_A", email: "secret" };
  app.emit("child-process-gone", {}, exit);
  app.emit("will-quit");
  expect(sdk.capture.mock.calls[0][0].user).toEqual({ id: "user_A" });
  expect(JSON.stringify(sdk.capture.mock.calls[0][0])).not.toContain("secret");
});

it("accepts startup evidence only from the original trusted document", () => {
  const seen = vi.fn();
  const { sender, send, frame, contents } = setup(seen);
  const state = {
    kind: "startup",
    phase: "state",
    stage: "ready",
    milestone: { outcome: "ready" },
  };
  send(sender, state);
  contents.emit("did-navigate");
  send({ ...sender, sender: {} }, state);
  send({ ...sender, senderFrame: { url: frame.url } }, state);
  frame.url = "https://other.invalid/";
  send(sender, state);
  frame.url = "http://localhost:6274/";
  send(sender, state);
  contents.emit("did-navigate");
  send(sender, state);
  expect(seen).toHaveBeenCalledExactlyOnceWith(state);
  expect(JSON.stringify(sdk.context)).not.toContain("milestone");
});
