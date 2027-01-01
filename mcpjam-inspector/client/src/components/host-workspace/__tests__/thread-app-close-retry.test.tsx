import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useThreadAppWorkspace } from "../ThreadAppPanel";
import { ThreadAppError } from "../thread-app-api";
import { composerFormStore } from "@/components/elicitation/composer-form-store";
import { pageStore } from "@/test/page-stores";

const f = vi.hoisted(() => ({
  discover: vi.fn(),
  open: vi.fn(),
  invoke: vi.fn(),
  close: vi.fn(),
  log: vi.fn(),
}));
vi.mock("../extension-log", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../extension-log")>()),
  logExtensionEvent: f.log,
}));
vi.mock("../thread-app-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../thread-app-api")>()),
  createThreadAppApi: () => ({
    ...f,
    discoverServer: async (...args: unknown[]) => ({
      entries: await f.discover(...args),
      mentions: { available: false },
      mentionsReported: true,
    }),
  }),
}));
vi.mock("@mcpjam/widget-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mcpjam/widget-react")>()),
  WidgetWorkspaceProvider: ({ children }: { children: ReactNode }) => children,
  WidgetWorkspaceSurfaceHost: () => null,
  useWidgetWorkspace: () => ({}),
  closeWorkspaceSurface: vi.fn(),
  useWidgetSurfaceAdmissionError: () => null,
}));
vi.mock("@/components/chat-v2/thread/mcp-apps/use-widget-host", () => ({
  useWidgetHost: () => ({}),
}));
vi.mock("@/components/tools/ResultsPanel", () => ({
  ResultsPanel: () => null,
}));
vi.mock("../server-settings-api", () => ({
  createServerSettingsApi: () => ({ discover: async () => false }),
}));

const scope = {
  projectId: "project",
  hostId: "client",
  threadId: "thread",
  pluginWorkspace: { version: 1 as const, workspaceId: "workspace" },
};
const servers = [{ serverId: "saved", name: "Saved server" }];
const declaration = { toolName: "app", title: "App", kind: "global" as const };
const first = {
  instanceToken: "first",
  instanceId: "first-instance",
  generation: 1,
  operationId: "first-operation",
};
const fresh = {
  instanceToken: "fresh",
  instanceId: "fresh-instance",
  generation: 1,
  operationId: "fresh-operation",
};
const refusal = () =>
  new ThreadAppError("TOOL_CALL_FAILED", { fromHost: true });
const rowOf = (result: { current: ReturnType<typeof useThreadAppWorkspace> }) =>
  result.current.apps[0];

describe("closing and retrying an App that failed to show", () => {
  afterEach(async () => {
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  beforeEach(() => {
    vi.resetAllMocks();
    f.discover.mockResolvedValue([declaration]);
    f.open.mockResolvedValueOnce(first).mockResolvedValueOnce(fresh);
    f.invoke.mockResolvedValue({ content: [] });
    f.close.mockResolvedValue(undefined);
  });

  it("closes the copy whose view failed to load, and the next open gets a fresh one", async () => {
    const { result } = renderHook(() => useThreadAppWorkspace(scope, servers));
    await act(async () => result.current.launch(servers[0], declaration));
    // The view's admission failed after the App opened.
    act(() =>
      result.current.appPorts!.renderOutcome!(rowOf(result).key, "error"),
    );
    await act(async () => result.current.close(rowOf(result)));
    expect(f.close).toHaveBeenCalledWith(first, expect.any(AbortSignal));
    expect(result.current.apps).toHaveLength(0);
    await act(async () => result.current.launch(servers[0], declaration));
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(f.invoke).toHaveBeenLastCalledWith(
      fresh,
      expect.any(AbortSignal),
      expect.any(Function),
      pageStore(composerFormStore),
    );
  });

  it("Retry after the host refused the activation ends that copy and opens a fresh one", async () => {
    // The host's answer is recorded for this activation and would be replayed.
    f.invoke.mockRejectedValueOnce(refusal());
    const { result } = renderHook(() => useThreadAppWorkspace(scope, servers));
    await act(async () => result.current.launch(servers[0], declaration));
    expect(rowOf(result).status).toBe("error");
    expect(rowOf(result).retryable).toBe(true);
    await act(async () => result.current.launch(servers[0], declaration));
    expect(f.close).toHaveBeenCalledWith(first, expect.any(AbortSignal));
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(f.invoke).toHaveBeenLastCalledWith(
      fresh,
      expect.any(AbortSignal),
      expect.any(Function),
      pageStore(composerFormStore),
    );
    expect(rowOf(result).status).toBe("live");
  });

  it("Retry after a failed close closes the refused copy again before opening a fresh one", async () => {
    f.invoke.mockRejectedValueOnce(refusal());
    f.close.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result } = renderHook(() => useThreadAppWorkspace(scope, servers));
    await act(async () => result.current.launch(servers[0], declaration));
    expect(rowOf(result).status).toBe("error");
    await act(async () => result.current.launch(servers[0], declaration));
    expect(f.close.mock.calls.map(([handle]) => handle)).toEqual([first, first]);
    expect(f.close.mock.invocationCallOrder[1]).toBeLessThan(
      f.open.mock.invocationCallOrder[1],
    );
    expect(f.invoke).toHaveBeenLastCalledWith(
      fresh,
      expect.any(AbortSignal),
      expect.any(Function),
      pageStore(composerFormStore),
    );
    expect(rowOf(result).status).toBe("live");
  });

  it("while the refused copy can't be closed, Retry opens nothing and Close closes it", async () => {
    f.invoke.mockRejectedValueOnce(refusal());
    f.close
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result } = renderHook(() => useThreadAppWorkspace(scope, servers));
    await act(async () => result.current.launch(servers[0], declaration));
    await act(async () => result.current.launch(servers[0], declaration));
    expect(f.open).toHaveBeenCalledTimes(1);
    expect(rowOf(result)).toMatchObject({ status: "error", retryable: true });
    await act(async () => result.current.close(rowOf(result)));
    expect(f.close).toHaveBeenCalledTimes(3);
    expect(f.close).toHaveBeenLastCalledWith(first, expect.any(AbortSignal));
    expect(result.current.apps).toHaveLength(0);
  });

  it("Retry that starts before the refused copy's close lands waits for it before opening", async () => {
    f.invoke.mockRejectedValueOnce(refusal());
    let closed!: () => void;
    f.close.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        closed = resolve;
      }),
    );
    const { result } = renderHook(() => useThreadAppWorkspace(scope, servers));
    await act(async () => result.current.launch(servers[0], declaration));
    expect(rowOf(result).status).toBe("error");
    let retry!: Promise<void>;
    await act(async () => {
      retry = result.current.launch(servers[0], declaration);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(f.open).toHaveBeenCalledTimes(1);
    await act(async () => {
      closed();
      await retry;
    });
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(f.invoke).toHaveBeenLastCalledWith(
      fresh,
      expect.any(AbortSignal),
      expect.any(Function),
      pageStore(composerFormStore),
    );
    expect(rowOf(result).status).toBe("live");
  });

  it("a close refused without a host code is not taken as already closed", async () => {
    f.invoke.mockRejectedValueOnce(refusal());
    // A proxy's JSON error without a code also reads as INSTANCE_UNAVAILABLE.
    f.close.mockRejectedValueOnce(new ThreadAppError("INSTANCE_UNAVAILABLE"));
    const { result } = renderHook(() => useThreadAppWorkspace(scope, servers));
    await act(async () => result.current.launch(servers[0], declaration));
    await act(async () => result.current.launch(servers[0], declaration));
    expect(f.close.mock.calls.map(([handle]) => handle)).toEqual([first, first]);
    expect(f.close.mock.invocationCallOrder[1]).toBeLessThan(
      f.open.mock.invocationCallOrder[1],
    );
    expect(rowOf(result).status).toBe("live");
  });

  it("the host saying the refused copy already ended counts as closed", async () => {
    f.invoke.mockRejectedValueOnce(refusal());
    f.close.mockRejectedValueOnce(
      new ThreadAppError("INSTANCE_UNAVAILABLE", { fromHost: true }),
    );
    const { result } = renderHook(() => useThreadAppWorkspace(scope, servers));
    await act(async () => result.current.launch(servers[0], declaration));
    await act(async () => result.current.launch(servers[0], declaration));
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(rowOf(result).status).toBe("live");
  });

  it("Close releases a Retry that waits on the refused copy's close, so the next open goes ahead", async () => {
    f.invoke.mockRejectedValueOnce(refusal());
    f.close.mockReturnValueOnce(new Promise<void>(() => {}));
    const { result } = renderHook(() => useThreadAppWorkspace(scope, servers));
    await act(async () => result.current.launch(servers[0], declaration));
    let retry!: Promise<void>;
    await act(async () => {
      retry = result.current.launch(servers[0], declaration);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => result.current.close(rowOf(result)));
    expect(f.close).toHaveBeenLastCalledWith(first, expect.any(AbortSignal));
    expect(result.current.apps).toHaveLength(0);
    await act(async () => retry);
    await act(async () => result.current.launch(servers[0], declaration));
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(rowOf(result).status).toBe("live");
  });

  it("Retry after a refused deep link opens the new copy at the same destination", async () => {
    f.invoke.mockRejectedValueOnce(refusal());
    const { result } = renderHook(() => useThreadAppWorkspace(scope, servers));
    await act(async () =>
      result.current.launch(servers[0], declaration, "https://app.test/board/7"),
    );
    await act(async () => result.current.launch(servers[0], declaration));
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(f.open.mock.calls[1][4]).toBe("https://app.test/board/7");
  });

  it("Retry after an unreadable response, such as a gateway error page, keeps the same activation", async () => {
    f.invoke.mockRejectedValueOnce(new ThreadAppError("INSTANCE_RESPONSE_INVALID"));
    const { result } = renderHook(() => useThreadAppWorkspace(scope, servers));
    await act(async () => result.current.launch(servers[0], declaration));
    expect(rowOf(result).status).toBe("error");
    await act(async () => result.current.launch(servers[0], declaration));
    expect(f.open).toHaveBeenCalledTimes(1);
    expect(f.close).not.toHaveBeenCalled();
    expect(f.invoke).toHaveBeenLastCalledWith(
      first,
      expect.any(AbortSignal),
      expect.any(Function),
      pageStore(composerFormStore),
    );
  });

  it("Retry after a lost response keeps the same activation (its receipt answers once)", async () => {
    f.invoke.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result } = renderHook(() => useThreadAppWorkspace(scope, servers));
    await act(async () => result.current.launch(servers[0], declaration));
    expect(rowOf(result).status).toBe("error");
    await act(async () => result.current.launch(servers[0], declaration));
    expect(f.open).toHaveBeenCalledTimes(1);
    expect(f.close).not.toHaveBeenCalled();
    expect(f.invoke).toHaveBeenLastCalledWith(
      first,
      expect.any(AbortSignal),
      expect.any(Function),
      pageStore(composerFormStore),
    );
    expect(rowOf(result).status).toBe("live");
  });
});
