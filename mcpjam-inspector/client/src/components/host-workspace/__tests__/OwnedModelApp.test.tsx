import { StrictMode, type ReactElement } from "react";
import {
  renderHook as renderBareHook,
  render as renderBare,
  screen,
  waitFor,
  act,
  type RenderHookOptions,
} from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { InspectorPageServices } from "@/test/inspector-page-services";
const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  invoke: vi.fn(),
  close: vi.fn(async () => {}),
  renderer: vi.fn(),
  track: vi.fn(),
  host: { environment: { draftHostContext: {} } },
}));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));
vi.mock("@/lib/session-token", () => ({ authFetch: mocks.fetch }));
vi.mock("../../chat-v2/thread/mcp-apps/use-widget-host", () => ({
  useWidgetHost: () => mocks.host,
}));
vi.mock("../use-app-context", () => ({
  useAppContext: vi.fn(() => ({ snapshot: { state: null }, update: vi.fn() })),
  withAppContext: (host: unknown) => host,
}));
vi.mock("../thread-app-host", () => ({
  createThreadAppHost: () => mocks.host,
}));
vi.mock("../thread-app-api", () => ({
  createThreadAppApi: () => ({ invoke: mocks.invoke, close: mocks.close }),
}));
vi.mock("@mcpjam/widget-react", () => ({
  UIType: { MCP_APPS: "mcp-apps", OPENAI_SDK: "openai-sdk" },
  WidgetHostProvider: ({ children }: any) => children,
  MCPAppsRenderer: (props: any) => {
    mocks.renderer(props);
    return <div>Owned App ready</div>;
  },
}));
import type { PluginMessageIntent } from "@/shared/plugin-message";
import {
  OwnedModelApp,
  OwnedModelAppPortsProvider,
  useOwnedModelAppWorkspace,
} from "../OwnedModelApp";

// The Inspector's pages send their requests through the services it provides.
const render = (ui: ReactElement) =>
  renderBare(ui, { wrapper: InspectorPageServices });
const renderHook = <Result, Props>(
  hook: (props: Props) => Result,
  options?: RenderHookOptions<Props>,
) => renderBareHook(hook, { wrapper: InspectorPageServices, ...options });
const marker = {
  instanceToken: "a".repeat(43),
  projectId: "p",
  workspaceId: "w",
  hostId: "h",
  serverId: "saved-id",
};
const handle = {
  ...marker,
  instanceId: "instance",
  resourceUri: "ui://app",
  widgetContent: { html: "app" },
  toolMetadata: {},
  appToolsEnabled: true,
};
const props = {
  serverId: "ordinary-name",
  toolCallId: "call",
  toolName: "pickFile",
  toolState: "output-available" as const,
  resourceUri: "ui://app",
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetch.mockResolvedValue(new Response(JSON.stringify(handle)));
  mocks.invoke.mockResolvedValue({ content: [] });
});
describe("owned model App boundary", () => {
  const saved = {
    ...marker,
    replay: { toolName: "pickFile", revision: "v1", signature: "c".repeat(64) },
  };
  it("keeps the live instance when its own chat hydrates", async () => {
    const view = render(<OwnedModelApp marker={saved} renderProps={props} />);
    const widget = await screen.findByText("Owned App ready");
    view.rerender(<OwnedModelApp marker={{ ...saved }} renderProps={props} replay />);
    await act(async () => {});
    expect(screen.getByText("Owned App ready")).toBe(widget);
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.close).not.toHaveBeenCalled();
  });

  it("opens, invokes and closes only the fresh instance on chat replay", async () => {
    const fresh = { ...marker, instanceToken: "b".repeat(43) };
    mocks.fetch.mockImplementation(async (path: string) =>
      Response.json(path.endsWith("/replay") ? fresh : { ...handle, ...fresh }),
    );
    const view = render(
      <StrictMode>
        <OwnedModelApp marker={saved} renderProps={props} replay />
      </StrictMode>,
    );
    await screen.findByText("Owned App ready");
    view.rerender(
      <StrictMode>
        <OwnedModelApp
          marker={{ ...saved }}
          renderProps={{ ...props, chatSessionId: "saved-chat" }}
          replay
        />
      </StrictMode>,
    );
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(mocks.fetch.mock.calls.filter(([path]) => path.endsWith("/replay"))).toHaveLength(1);
    expect(mocks.fetch.mock.calls[0][0]).toMatch(/model\/replay$/);
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toMatchObject({ replay: saved.replay });
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).not.toHaveProperty("instanceToken");
    for (const [path, init] of mocks.fetch.mock.calls.slice(1)) {
      expect(path).toMatch(/model\/open$/);
      expect(JSON.parse(init.body).instanceToken).toBe(fresh.instanceToken);
    }
    await mocks.renderer.mock.calls.at(-1)![0].onCallTool("cad.listParts", {});
    expect(mocks.invoke.mock.calls[0][0].instanceToken).toBe(fresh.instanceToken);
    view.unmount();
    await waitFor(() => expect(mocks.close).toHaveBeenCalledOnce());
    expect(mocks.close).toHaveBeenCalledWith(
      expect.objectContaining({ instanceToken: fresh.instanceToken }),
      expect.any(AbortSignal),
    );
  });
  it("closes the fresh instance when unmounted during open", async () => {
    const fresh = { ...marker, instanceToken: "b".repeat(43) };
    mocks.fetch.mockResolvedValueOnce(Response.json(fresh)).mockReturnValueOnce(
      new Promise<Response>(() => {}),
    );
    const view = render(<OwnedModelApp marker={saved} renderProps={props} replay />);
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
    const [, request] = mocks.fetch.mock.calls[1];
    view.unmount();
    await waitFor(() => expect(mocks.close).toHaveBeenCalledOnce());
    expect(request.signal.aborted).toBe(true);
    expect(mocks.close).toHaveBeenCalledWith(
      expect.objectContaining({ instanceToken: fresh.instanceToken }),
      expect.any(AbortSignal),
    );
    expect(mocks.renderer).not.toHaveBeenCalled();
  });

  it("never opens the saved token after a refused replay", async () => {
    mocks.fetch.mockResolvedValue(new Response("denied", { status: 403 }));
    render(<OwnedModelApp marker={saved} renderProps={props} replay />);
    await screen.findByRole("alert");
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.renderer).not.toHaveBeenCalled();
    expect(mocks.close).not.toHaveBeenCalled();
  });

  it("waits for authenticated loading and overrides ordinary calls with the owned API", async () => {
    let resolve!: (response: Response) => void;
    mocks.fetch.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const generic = vi.fn();
    render(
      <OwnedModelApp
        marker={marker}
        renderProps={{
          ...props,
          onCallTool: generic,
          toolOutput: {
            content: [],
            _meta: { "mcpjam/model-app": marker, keep: "value" },
          },
          toolResponseMetadata: { "mcpjam/model-app": marker, keep: "value" },
        }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Opening App");
    expect(mocks.renderer).not.toHaveBeenCalled();
    await act(async () => resolve(new Response(JSON.stringify(handle))));
    await screen.findByText("Owned App ready");
    const rendered = mocks.renderer.mock.calls.at(-1)![0];
    expect(rendered.serverId).toBe("saved-id");
    expect(rendered.toolResponseMetadata).toEqual({ keep: "value" });
    expect(rendered.toolOutput).toEqual({
      content: [],
      _meta: { keep: "value" },
    });
    await rendered.onCallTool("cad.listParts", {});
    expect(mocks.invoke).toHaveBeenCalledOnce();
    expect(generic).not.toHaveBeenCalled();
    expect(mocks.invoke.mock.calls[0][3]).toEqual({
      name: "cad.listParts",
      arguments: {},
    });
  });
  it("never falls back to a generic renderer when ownership expires", async () => {
    mocks.fetch.mockResolvedValue(new Response("denied", { status: 403 }));
    render(<OwnedModelApp marker={marker} renderProps={props} />);
    await screen.findByRole("alert");
    expect(mocks.renderer).not.toHaveBeenCalled();
  });
  it("refuses malformed metadata without fetching", () => {
    render(
      <OwnedModelApp marker={{ unavailable: true }} renderProps={props} />,
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it("closes the explicit owner at teardown", async () => {
    const view = render(<OwnedModelApp marker={marker} renderProps={props} />);
    await screen.findByText("Owned App ready");
    view.unmount();
    await waitFor(() => expect(mocks.close).toHaveBeenCalledOnce());
  });
});

it("publishes the same removable attachments and private reference once, then revokes on close", () => {
  const send = vi.fn(async () => true);
  const { result } = renderHook(() =>
    useOwnedModelAppWorkspace(send, { ...marker, key: "actor" }),
  );
  const remove = vi.fn();
  const attachments = [{ id: "context", title: "Part", remove }];
  const firstValue = result.current.value;
  act(() =>
    result.current.value.publishContext(
      marker.instanceToken,
      attachments,
      marker,
    ),
  );
  expect(result.current.attachments).toEqual(attachments);
  expect(result.current.references).toEqual([marker.instanceToken]);
  expect(result.current.value).toBe(firstValue);
  result.current.attachments[0].remove();
  expect(remove).toHaveBeenCalledOnce();
  act(() =>
    result.current.value.publishContext(marker.instanceToken, null, marker),
  );
  expect(result.current.references).toEqual([]);
});

it("fences old publishers and dispatchers across actor, workspace and admission changes", async () => {
  const send = vi.fn(async () => true);
  const scope = { ...marker, key: "actor-one" };
  const { result, rerender } = renderHook(
    ({ scope }) => useOwnedModelAppWorkspace(send, scope),
    { initialProps: { scope: scope as typeof scope | null } },
  );
  const attachments = [{ id: "context", title: "Part" }];
  const original = result.current.value;
  act(() => original.publishContext(marker.instanceToken, attachments, marker));
  expect(result.current.references).toEqual([marker.instanceToken]);
  rerender({ scope: { ...scope, key: "actor-two" } });
  expect(result.current.references).toEqual([]);
  act(() => original.publishContext(marker.instanceToken, attachments, marker));
  expect(result.current.references).toEqual([]);
  expect(await original.sendMessage({} as never, () => true)).toBe(false);
  expect(send).not.toHaveBeenCalled();
  act(() =>
    result.current.value.publishContext(marker.instanceToken, attachments, {
      ...marker,
      workspaceId: "foreign-workspace",
    }),
  );
  expect(result.current.references).toEqual([]);
  rerender({ scope: null });
  act(() =>
    result.current.value.publishContext(
      marker.instanceToken,
      attachments,
      marker,
    ),
  );
  expect(result.current.references).toEqual([]);
  rerender({ scope });
  expect(result.current.references).toEqual([]);
  act(() => original.publishContext(marker.instanceToken, attachments, marker));
  expect(result.current.references).toEqual([]);
  act(() =>
    result.current.value.publishContext(
      marker.instanceToken,
      attachments,
      marker,
    ),
  );
  expect(result.current.references).toEqual([marker.instanceToken]);
});

it("prepares a new-chat transfer only for the exact live inline source", async () => {
  const send = vi.fn(async () => true);
  const { result, rerender } = renderHook(
    ({ scope }) => useOwnedModelAppWorkspace(send, scope),
    { initialProps: { scope: { ...marker, key: "actor-one" } } },
  );
  const intent = {
    instanceToken: marker.instanceToken,
    operationId: "operation",
    sourceThreadId: "thread",
    params: {
      role: "user",
      content: [{ type: "text", text: "Hello" }],
      _meta: { "openai/message": { target: "new", send: true } },
    },
  } as PluginMessageIntent;
  const live = vi.fn(() => true);
  const source = {
    serverId: marker.serverId,
    threadId: "thread",
    isLive: live,
  };
  const dispose = result.current.value.registerMessageSource(
    marker.instanceToken,
    source,
    marker,
  );
  mocks.fetch.mockImplementation(
    async () =>
      new Response(JSON.stringify({ preparationToken: "b".repeat(43) })),
  );
  expect(await result.current.prepareMessage(intent, () => true)).toEqual({
    ...intent,
    preparationToken: "b".repeat(43),
  });
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toMatchObject({
    serverId: marker.serverId,
    intent,
  });
  expect(
    await result.current.prepareMessage(
      { ...intent, sourceThreadId: "foreign" },
      () => true,
    ),
  ).toBeNull();
  expect(mocks.fetch).toHaveBeenCalledOnce();
  dispose();
  expect(await result.current.prepareMessage(intent, () => true)).toBeNull();
  const previous = result.current.prepareMessage;
  result.current.value.registerMessageSource(
    marker.instanceToken,
    source,
    marker,
  );
  rerender({ scope: { ...marker, key: "actor-two" } });
  expect(await previous(intent, () => true)).toBeNull();
  expect(await result.current.prepareMessage(intent, () => true)).toBeNull();
  expect(mocks.fetch).toHaveBeenCalledOnce();
});

it("refuses inline transfer results after source closure during admission", async () => {
  const { result } = renderHook(() =>
    useOwnedModelAppWorkspace(vi.fn(), { ...marker, key: "actor" }),
  );
  const dispose = result.current.value.registerMessageSource(
    marker.instanceToken,
    {
      serverId: marker.serverId,
      threadId: "thread",
      isLive: () => true,
    },
    marker,
  );
  let finish!: (value: Response) => void;
  mocks.fetch.mockReturnValue(
    new Promise<Response>((resolve) => {
      finish = resolve;
    }),
  );
  const pending = result.current.prepareMessage(
    { instanceToken: marker.instanceToken, sourceThreadId: "thread" } as never,
    () => true,
  );
  dispose();
  finish(new Response(JSON.stringify({ preparationToken: "b".repeat(43) })));
  expect(await pending).toBeNull();
});

it("keeps the inline preparation source stable across equivalent marker renders", async () => {
  mocks.fetch.mockImplementation(
    async (path: string) =>
      new Response(
        JSON.stringify(
          path.endsWith("model/open")
            ? { ...handle, messageEnabled: true }
            : { preparationToken: "b".repeat(43) },
        ),
      ),
  );
  let workspace!: ReturnType<typeof useOwnedModelAppWorkspace>;
  const send = vi.fn();
  function Root({ revision }: { revision: number }) {
    workspace = useOwnedModelAppWorkspace(send, { ...marker, key: "actor" });
    return (
      <OwnedModelAppPortsProvider value={workspace.value}>
        <span>{revision}</span>
        <OwnedModelApp
          marker={{ ...marker }}
          renderProps={{ ...props, chatSessionId: "thread" }}
        />
      </OwnedModelAppPortsProvider>
    );
  }
  const view = render(<Root revision={1} />);
  await screen.findByText("Owned App ready");
  const intent = {
    instanceToken: marker.instanceToken,
    sourceThreadId: "thread",
  } as PluginMessageIntent;
  let finish!: (response: Response) => void;
  mocks.fetch.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve;
    }),
  );
  const pending = workspace.prepareMessage(intent, () => true);
  view.rerender(<Root revision={2} />);
  finish(new Response(JSON.stringify({ preparationToken: "b".repeat(43) })));
  expect(await pending).toEqual({
    ...intent,
    preparationToken: "b".repeat(43),
  });
});

function LaunchHealthFixture({ visible = true }: { visible?: boolean }) {
  const workspace = useOwnedModelAppWorkspace(async () => true, { ...marker, key: "owner" }, true, false, "codex");
  return <OwnedModelAppPortsProvider value={workspace.value}>
    {visible && <OwnedModelApp marker={marker} renderProps={props} />}
  </OwnedModelAppPortsProvider>;
}

it("counts model App readiness once across remounting a retained marker", async () => {
  mocks.fetch.mockImplementation(async () => new Response(JSON.stringify(handle)));
  const ui = render(<StrictMode><LaunchHealthFixture /></StrictMode>);
  await screen.findByText("Owned App ready");
  expect(mocks.track).not.toHaveBeenCalled();
  act(() => mocks.renderer.mock.calls.at(-1)![0].onInitialRenderOutcome("ready"));
  ui.rerender(<StrictMode><LaunchHealthFixture visible={false} /></StrictMode>);
  ui.rerender(<StrictMode><LaunchHealthFixture /></StrictMode>);
  await screen.findByText("Owned App ready");
  act(() => mocks.renderer.mock.calls.at(-1)![0].onInitialRenderOutcome("ready"));
  expect(mocks.track).toHaveBeenCalledOnce();
  expect(mocks.track.mock.calls[0]).toEqual(["extension_launch_completed", {
    launch_kind: "thread", host_profile: "codex", outcome: "success", failure_stage: "none", location: "host_workspace",
  }]);
  expect(JSON.stringify(mocks.track.mock.calls)).not.toContain(marker.instanceToken);
});

it("counts a model App rendering error and excludes explicit policy denial", async () => {
  const ui = render(<LaunchHealthFixture />);
  await screen.findByText("Owned App ready");
  act(() => mocks.renderer.mock.calls.at(-1)![0].onInitialRenderOutcome("error"));
  expect(mocks.track.mock.calls[0][1].failure_stage).toBe("rendering");
  ui.unmount();
  mocks.track.mockClear();
  mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ code: "PLUGIN_EXTENSION_DISABLED" }), { status: 403 }));
  render(<LaunchHealthFixture />);
  await screen.findByRole("alert");
  expect(mocks.track).not.toHaveBeenCalled();
});

it("keeps an in-flight App call and its instance when workspace presentation changes", async () => {
  let finish!: (result: { content: [] }) => void;
  mocks.invoke.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const send = async () => true;
  function Root({ revision }: { revision: number }) {
    const workspace = useOwnedModelAppWorkspace(send, { ...marker, key: "actor" });
    return <OwnedModelAppPortsProvider value={{ ...workspace.value, canInvoke: () => revision === 1 }}>
      <OwnedModelApp marker={marker} renderProps={props} />
    </OwnedModelAppPortsProvider>;
  }
  const view = render(<Root revision={1} />);
  await screen.findByText("Owned App ready");
  const call = mocks.renderer.mock.calls.at(-1)![0].onCallTool("cad.reviewForm", {});
  view.rerender(<Root revision={2} />);
  expect(mocks.fetch).toHaveBeenCalledOnce();
  expect(mocks.close).not.toHaveBeenCalled();
  finish({ content: [] });
  await expect(call).resolves.toEqual({ content: [] });
  expect(mocks.invoke).toHaveBeenCalledOnce();
});
