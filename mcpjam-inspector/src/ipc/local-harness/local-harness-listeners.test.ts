import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerLocalHarnessListeners } from "./local-harness-listeners";

vi.mock("electron", () => ({
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: { handle: vi.fn() },
  safeStorage: {},
}));
vi.mock("electron-log", () => ({ default: { warn: vi.fn() } }));

const origin = "http://127.0.0.1:6274";

function installPicker(senderId = 7) {
  registerLocalHarnessListeners(
    () => ({ webContents: { id: 7 } }) as BrowserWindow,
    () => origin,
    () => "inspector-session",
  );
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(
    ([channel]) => channel === "local-harness:pick-workspace",
  )?.[1];
  if (!handler) throw new Error("Workspace picker was not registered");
  const event = { sender: { id: senderId } } as IpcMainInvokeEvent;
  return (authorization?: string, harnessId = "codex") => handler(event, authorization, harnessId);
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("native workspace picker", () => {
  it("registers the chosen directory with the member bearer and selected client's rollout", async () => {
    const picked = "C:/work/custom";
    const grant = { workspaceGrantId: "chosen-folder", displayRoot: "~/work/custom" };
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [picked] });
    const fetch = vi.fn().mockResolvedValue(Response.json(grant));
    vi.stubGlobal("fetch", fetch);

    await expect(installPicker()("Bearer signed-in-member")).resolves.toEqual(grant);
    expect(dialog.showOpenDialog).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      title: "Choose the folder Codex may work in",
    }));
    expect(fetch).toHaveBeenCalledWith(`${origin}/api/mcp/local-harness/workspace-grant`, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer signed-in-member",
        origin,
        "X-MCP-Session-Auth": "Bearer inspector-session",
      },
      body: JSON.stringify({ path: picked, harnessId: "codex" }),
    });
  });

  it("does not register a folder after cancelling the OS dialog", async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: true, filePaths: [] });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    await expect(installPicker()("Bearer signed-in-member")).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects an untrusted sender and a missing member token before opening the dialog", async () => {
    await expect(installPicker(9)("Bearer signed-in-member")).rejects.toThrow("untrusted renderer");
    await expect(installPicker()()).rejects.toThrow("Sign in");
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
  });
});
