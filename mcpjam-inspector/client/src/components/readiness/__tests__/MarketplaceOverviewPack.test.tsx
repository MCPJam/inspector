import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { MarketplaceOverview } from "../MarketplaceOverview";

vi.mock("@/hooks/use-shared-account-check-block", () => ({
  useSharedAccountCheckBlock: () => undefined,
}));

const api = vi.hoisted(() => ({
  listServerSubmissions: vi.fn(),
  createDirectorySubmission: vi.fn(),
  getDirectorySubmission: vi.fn(),
  updateDirectorySubmission: vi.fn(),
  getPublishingPack: vi.fn(),
  generatePublishingPack: vi.fn(),
}));
vi.mock("@/lib/apis/directory-submissions-api", () => api);
vi.mock("@/lib/apis/directory-readiness-api", () => ({
  readinessPlatformClient: () => api,
}));

it("allows a ZIP or folder to be imported before a server has been selected", async () => {
  api.listServerSubmissions.mockResolvedValue([]);
  const onImport = vi.fn();
  render(
    <MarketplaceOverview
      projectId="p"
      directory="openai"
      pluginsEnabled
      onOpen={vi.fn()}
      onImport={onImport}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Import ZIP or folder" }),
  );
  expect(onImport).toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "Generate publishing pack" }),
  ).toBeDisabled();
});

describe("existing package at the marketplace entry point", () => {
  it("binds the exact imported version before generating and opening the editor", async () => {
    api.listServerSubmissions.mockResolvedValue([]);
    api.createDirectorySubmission.mockResolvedValue({
      id: "s",
      serverId: "library",
    });
    api.getDirectorySubmission.mockResolvedValue({ id: "s", revision: 2 });
    api.getPublishingPack.mockResolvedValue({ revision: 0 });
    const onOpen = vi.fn();
    render(
      <MarketplaceOverview
        projectId="p"
        serverId="library"
        directory="openai"
        pluginsEnabled
        importedPlugin={{ pluginVersionId: "imported" }}
        onImport={vi.fn()}
        onOpen={onOpen}
      />,
    );
    const generate = await screen.findByRole("button", {
      name: "Generate publishing pack",
    });
    await waitFor(() => expect(generate).toBeEnabled());
    await userEvent.click(generate);
    await waitFor(() =>
      expect(onOpen).toHaveBeenCalledWith("s", false, "library", true),
    );
    expect(api.updateDirectorySubmission).toHaveBeenCalledWith(
      { projectId: "p", submissionId: "s" },
      { expectedRevision: 2, plugin: { pluginVersionId: "imported" } },
    );
    expect(api.generatePublishingPack).toHaveBeenCalledWith({
      projectId: "p",
      submissionId: "s",
      expectedRevision: 0,
    });
  });
});
