import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, waitFor } from "@testing-library/react";
import { renderWithProviders, screen } from "@/test";
import { ImportDatasetDialog } from "../import-dataset-dialog";
import {
  AuthoringRequestError,
  authoringRequest,
} from "@/lib/apis/eval-authoring-api";
import { readImportDialogResume } from "@/lib/import-dialog-resume";
import type { ConnectionStatus } from "@/state/app-types";

vi.mock("@/lib/apis/eval-authoring-api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authoringRequest: vi.fn(),
}));

const EXPIRED =
  'Your sign-in to "linden-omega" expired, and its server doesn\'t let MCPJam renew it. Reconnect "linden-omega" to continue.';
const servers = [{ _id: "srv_1", name: "linden-omega" }];

function upload(name = "cases.md", content = "Find projects") {
  const file = new File([content], name);
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => new TextEncoder().encode(content).buffer,
  });
  fireEvent.change(screen.getByLabelText("Document file"), {
    target: { files: [file] },
  });
}

function render(
  overrides: Partial<Parameters<typeof ImportDatasetDialog>[0]> = {},
  status: ConnectionStatus = "failed",
) {
  const onReconnectServer = vi.fn(async () => ({ status: "reauth" }));
  renderWithProviders(
    <ImportDatasetDialog
      open
      onOpenChange={vi.fn()}
      projectId="project"
      suiteId="suite"
      servers={servers}
      serverStatus={() => status}
      onReconnectServer={onReconnectServer}
      {...overrides}
    />,
  );
  return { onReconnectServer };
}

async function failExtract(details: Record<string, unknown>, message = EXPIRED) {
  vi.mocked(authoringRequest).mockRejectedValueOnce(
    new AuthoringRequestError(message, 401, details),
  );
  upload();
  fireEvent.click(screen.getByRole("button", { name: "Extract cases" }));
  await screen.findByText(message);
}

describe("ImportDatasetDialog sign-in", () => {
  beforeEach(() => {
    vi.mocked(authoringRequest).mockReset();
    window.sessionStorage.clear();
  });

  it("offers Reconnect when the server's sign-in is gone, and keeps the record while it leaves for sign-in", async () => {
    const { onReconnectServer } = render();
    await failExtract({ oauthRequired: true, serverId: "srv_1" });

    expect(
      screen.getByText(
        'Reconnecting leaves this page to sign in to "linden-omega". When you return, choose the file again.',
      ),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: 'Reconnect "linden-omega"' }),
    );

    expect(onReconnectServer).toHaveBeenCalledWith("linden-omega");
    expect(
      await screen.findByText('Opening sign-in for "linden-omega"…'),
    ).toBeInTheDocument();
    expect(readImportDialogResume("suite")).toEqual({
      suiteId: "suite",
      serverId: "srv_1",
      fileName: "cases.md",
    });
  });

  it("offers no Reconnect for an error that is not about sign-in", async () => {
    render();
    await failExtract({ serverId: "srv_1" }, "The suite has no tools.");

    expect(
      screen.queryByRole("button", { name: /Reconnect/ }),
    ).not.toBeInTheDocument();
  });

  it("offers no Reconnect for a server it cannot name", async () => {
    render();
    await failExtract({ oauthRequired: true, serverId: "srv_unknown" });

    expect(
      screen.queryByRole("button", { name: /Reconnect/ }),
    ).not.toBeInTheDocument();
  });

  it("says why a reconnect that stayed on the page failed, and drops the record", async () => {
    const onReconnectServer = vi.fn(async () => ({
      status: "failed",
      error: "Server unreachable.",
    }));
    render({ onReconnectServer });
    await failExtract({ oauthRequired: true, serverId: "srv_1" });

    fireEvent.click(
      screen.getByRole("button", { name: 'Reconnect "linden-omega"' }),
    );

    expect(await screen.findByText("Server unreachable.")).toBeInTheDocument();
    expect(readImportDialogResume("suite")).toBeNull();
  });

  it("drops the record when the user cancels while a reconnect is in flight", async () => {
    let finish: (value: { status: string; error?: string }) => void = () => {};
    const onReconnectServer = vi.fn(
      () =>
        new Promise<{ status: string; error?: string }>((resolve) => {
          finish = resolve;
        }),
    );
    render({ onReconnectServer });
    await failExtract({ oauthRequired: true, serverId: "srv_1" });

    fireEvent.click(
      screen.getByRole("button", { name: 'Reconnect "linden-omega"' }),
    );
    expect(readImportDialogResume("suite")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    finish({ status: "failed", error: "Server unreachable." });

    await waitFor(() => expect(readImportDialogResume("suite")).toBeNull());
  });

  it("asks for the file again once the server is connected after sign-in", async () => {
    render(
      {
        returnedFrom: {
          suiteId: "suite",
          serverId: "srv_1",
          fileName: "cases.md",
        },
      },
      "connected",
    );

    expect(
      screen.getByText(
        'Signed in to "linden-omega". Choose "cases.md" again to extract cases.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Reconnect/ }),
    ).not.toBeInTheDocument();
  });

  it("offers Reconnect again when sign-in did not finish", () => {
    render({
      returnedFrom: { suiteId: "suite", serverId: "srv_1", fileName: "cases.md" },
    });

    expect(
      screen.getByText(
        '"linden-omega" is still not connected. Reconnect to sign in again.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: 'Reconnect "linden-omega"' }),
    ).toBeInTheDocument();
  });

  it("clears the record once it has reopened the dialog", async () => {
    window.sessionStorage.setItem(
      "mcpjam-import-dialog-resume",
      JSON.stringify({ suiteId: "suite", serverId: "srv_1", savedAt: Date.now() }),
    );
    render({ returnedFrom: { suiteId: "suite", serverId: "srv_1" } }, "connected");

    await waitFor(() => expect(readImportDialogResume("suite")).toBeNull());
  });
});
