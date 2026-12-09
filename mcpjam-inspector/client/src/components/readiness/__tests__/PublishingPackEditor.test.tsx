import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  editPublishingDraft,
  generatePublishingDraft,
  publishingPackGaps,
} from "@mcpjam/sdk/browser";
import { PublishingPackEditor } from "../PublishingPackEditor";

const api = vi.hoisted(() => ({
  getPublishingPack: vi.fn(),
  generatePublishingPack: vi.fn(),
  updatePublishingPack: vi.fn(),
  savePublishingPackRevision: vi.fn(),
  listPublishingPackRevisions: vi.fn(),
  comparePublishingPack: vi.fn(),
  downloadPublishingPack: vi.fn(),
  verifyPublishingPackVideo: vi.fn(),
}));
const download = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apis/directory-readiness-api", () => ({
  readinessPlatformClient: () => api,
}));
vi.mock("@/lib/apis/publishing-pack-files", () => ({
  downloadPublishingPackFile: download,
}));
vi.mock("@/hooks/usePluginImportApi", () => ({
  usePluginImportActions: () => ({}),
}));

const scope = { projectId: "project", submissionId: "submission" };
const source = {
  directory: "openai" as const,
  server: {
    name: "Library",
    url: "https://library.example/mcp",
    authentication: "oauth",
    tools: [
      {
        name: "list_titles",
        description: "List book titles",
        annotations: { readOnlyHint: true },
      },
    ],
  },
};
const draft = generatePublishingDraft(source);
const view = { revision: 1, draft, gaps: publishingPackGaps(draft) };
function show() {
  return render(
    <PublishingPackEditor
      {...scope}
      directory="openai"
      flushAnswers={async () => true}
      onClose={vi.fn()}
      onImport={vi.fn()}
    />,
  );
}

describe("publishing pack editor", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.getPublishingPack.mockResolvedValue({
      revision: 0,
      draft: null,
      gaps: [],
    });
    api.generatePublishingPack.mockResolvedValue(view);
    api.listPublishingPackRevisions.mockResolvedValue({
      revisions: [],
      baseline: null,
    });
    api.comparePublishingPack.mockResolvedValue({
      comparison: null,
      baseline: null,
    });
    api.savePublishingPackRevision.mockResolvedValue({
      number: 4,
      draftRevision: 1,
    });
    api.downloadPublishingPack.mockResolvedValue({
      filename: "plugin.zip",
      url: "https://storage.example/archive",
      sha256: "saved-digest",
    });
    download.mockResolvedValue(undefined);
  });
  it("generates a URL-start draft and downloads the immutable plugin ZIP for the saved revision", async () => {
    show();
    await screen.findByLabelText("Listing name");
    expect(api.generatePublishingPack).toHaveBeenCalledWith(
      { ...scope, expectedRevision: 0 },
      expect.anything(),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Download plugin ZIP" }),
    );
    await screen.findByText("Downloaded plugin.zip from revision 4.");
    expect(api.savePublishingPackRevision).toHaveBeenCalledWith({
      ...scope,
      expectedRevision: 1,
      idempotencyKey: expect.any(String),
    });
    expect(api.downloadPublishingPack).toHaveBeenCalledWith({
      ...scope,
      number: 4,
      kind: "plugin",
    });
    expect(download).toHaveBeenCalledWith(
      await api.downloadPublishingPack.mock.results[0].value,
    );
  });
  it("keeps edited listing copy and explicitly confirmed worldwide availability when regenerating", async () => {
    const listing = { displayName: "Book desk", countries: [] };
    const next = {
      ...view,
      revision: 2,
      draft: editPublishingDraft(draft, { listing }),
    };
    api.updatePublishingPack.mockResolvedValue(next);
    api.generatePublishingPack
      .mockResolvedValueOnce(view)
      .mockResolvedValueOnce({ ...next, revision: 3 });
    show();
    const name = await screen.findByLabelText("Listing name");
    await userEvent.clear(name);
    await userEvent.type(name, listing.displayName);
    await userEvent.click(
      screen.getByRole("button", { name: "Confirm worldwide availability" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    await screen.findByText(
      "Draft refreshed from the server and latest evidence.",
    );
    expect(api.updatePublishingPack).toHaveBeenCalledWith({
      ...scope,
      expectedRevision: 1,
      edits: { listing },
    });
    expect(api.generatePublishingPack).toHaveBeenLastCalledWith({
      ...scope,
      expectedRevision: 2,
    });
    expect(screen.getByLabelText("Listing name")).toHaveValue(
      listing.displayName,
    );
  });
  it("preserves edit conflicts for recovery and allows downloading incomplete drafts", async () => {
    api.updatePublishingPack.mockRejectedValue(
      new Error("Another member updated this draft."),
    );
    show();
    const field = await screen.findByLabelText("Listing name");
    await userEvent.type(field, " edits");
    await userEvent.click(screen.getByRole("button", { name: "Save edits" }));
    await screen.findByText("Another member updated this draft.");
    expect(field).toHaveValue(draft.listing.displayName + " edits");
    expect(
      screen.getByRole("button", { name: "Discard local edits and reload" }),
    ).toBeEnabled();
    await userEvent.click(
      screen.getByRole("button", { name: "Discard local edits and reload" }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Listing name")).toHaveValue(
        draft.listing.displayName,
      ),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Download draft" }),
    );
    await waitFor(() =>
      expect(api.downloadPublishingPack).toHaveBeenCalledWith({
        ...scope,
        number: 4,
        kind: "pack",
      }),
    );
  });
  it("lets a team member reopen a pack by ID and retrieve an older revision without regenerating it", async () => {
    api.getPublishingPack.mockResolvedValue(view);
    const rev = (number: number) => ({
      number,
      draftRevision: number,
      createdAt: 1773000000000,
      packSha256: String(number),
    });
    api.listPublishingPackRevisions
      .mockResolvedValueOnce({
        revisions: [rev(7)],
        nextBefore: 7,
        baseline: null,
      })
      .mockResolvedValueOnce({
        revisions: [rev(6)],
        nextBefore: null,
        baseline: null,
      });
    show();
    await screen.findByLabelText("Listing name");
    await userEvent.click(screen.getByRole("tab", { name: "Revisions" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Load older revisions" }),
    );
    const links = await screen.findAllByRole("button", {
      name: "Download pack",
    });
    await userEvent.click(links[1]);
    await waitFor(() =>
      expect(api.downloadPublishingPack).toHaveBeenCalledWith({
        ...scope,
        number: 6,
        kind: "pack",
      }),
    );
    expect(api.generatePublishingPack).not.toHaveBeenCalled();
    expect(api.savePublishingPackRevision).not.toHaveBeenCalled();
  });
});

describe("publishing pack media export", () => {
  it("requires the publisher to preview a private capture before approving it and sends only its ID", async () => {
    const signedPreview = "https://preview.example/screenshot.png";
    const mediaDraft = {
      ...draft,
      evidence: {
        ...draft.evidence,
        media: [
          {
            id: "fixture-screenshot",
            kind: "screenshot" as const,
            filename: "catalog.png",
            approved: false,
          },
        ],
      },
    };
    const current = {
      ...view,
      draft: mediaDraft,
      mediaPreviews: [{ id: "fixture-screenshot", url: signedPreview }],
    };
    api.getPublishingPack.mockResolvedValue(current);
    api.updatePublishingPack.mockResolvedValue({ ...current, revision: 2 });
    show();
    await screen.findByLabelText("Listing name");
    await userEvent.click(
      screen.getByRole("tab", { name: "Rehearsal & evidence" }),
    );
    const approve = screen.getByRole("checkbox", {
      name: "Include in the downloaded pack",
    });
    expect(approve).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Preview" }));
    const preview = screen.getByRole("img", { name: "catalog.png" });
    expect(preview).toHaveAttribute("src", signedPreview);
    fireEvent.load(preview);
    await userEvent.click(approve);
    await userEvent.click(screen.getByRole("button", { name: "Save edits" }));
    expect(api.updatePublishingPack).toHaveBeenCalledWith({
      ...scope,
      expectedRevision: 1,
      edits: { approvedMediaIds: ["fixture-screenshot"], listing: {} },
    });
  });
});
