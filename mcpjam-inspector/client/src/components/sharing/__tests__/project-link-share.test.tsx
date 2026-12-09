import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DropdownMenuItem } from "@mcpjam/design-system/dropdown-menu";
import { AppRouteReactContext } from "@/lib/app-route-context";
import { copyToClipboard } from "@/lib/clipboard";
import {
  ProjectLinkRowActions,
  ProjectLinkShareButton,
} from "../project-link-share";

vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: vi.fn() }));

const target = {
  projectId: "projectsource1234",
  resourceType: "eval run" as const,
  resourceName: "Checkout · Run #12",
  path: "/evaluate/suite/checkout/runs/run-12",
};

function renderShare({
  row = false,
  onDelete,
  onOpenRow,
  outsideButton = false,
  projectId = target.projectId,
}: {
  row?: boolean;
  onDelete?: () => void;
  onOpenRow?: () => void;
  outsideButton?: boolean;
  projectId?: string;
} = {}) {
  return render(
    <AppRouteReactContext.Provider
      value={{
        activeProject: { sharedProjectId: projectId, name: "Commerce" },
        isAuthenticated: true,
        workOsUser: { id: "user" },
      }}
    >
      <div onClick={onOpenRow}>
        {row ? (
          <ProjectLinkRowActions target={target}>
            {onDelete && (
              <DropdownMenuItem onSelect={onDelete}>Delete run</DropdownMenuItem>
            )}
          </ProjectLinkRowActions>
        ) : (
          <ProjectLinkShareButton target={target} />
        )}
      </div>
      {outsideButton && <button type="button">Outside action</button>}
    </AppRouteReactContext.Provider>,
  );
}

describe("project sharing", () => {
  it("copies the selected row link, resets feedback and restores focus", async () => {
    const user = userEvent.setup();
    vi.mocked(copyToClipboard).mockResolvedValue(true);
    renderShare({ row: true, onDelete: vi.fn() });
    const trigger = screen.getByRole("button", {
      name: "Actions for Checkout · Run #12",
    });

    async function openShare() {
      await user.click(trigger);
      expect(screen.getByRole("menuitem", { name: "Delete run" })).toBeVisible();
      await user.click(screen.getByRole("menuitem", { name: "Share" }));
      await screen.findByRole("dialog", { name: "Share eval run" });
    }

    await openShare();
    const url = window.location.origin + "/p/projectsource1234" + target.path;
    expect(screen.getByRole("textbox", { name: "Link to share" })).toHaveValue(
      url,
    );
    expect(
      screen.getByText("Commerce members can open this link."),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(copyToClipboard).toHaveBeenCalledWith(url);
    expect(
      await screen.findByRole("button", { name: "Link copied" }),
    ).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    await openShare();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeVisible();
  });

  it("opens the popover directly when Share is the only row action", async () => {
    const user = userEvent.setup();
    const onOpenRow = vi.fn();
    renderShare({ row: true, onOpenRow });
    const trigger = screen.getByRole("button", {
      name: "Share Checkout · Run #12",
    });
    expect(screen.queryByRole("button", { name: /Actions for/ })).toBeNull();
    await user.click(trigger);
    expect(
      screen.getByRole("dialog", { name: "Share eval run" }),
    ).toBeVisible();
    expect(onOpenRow).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("preserves outside focus when closing a popover opened from the menu", async () => {
    const user = userEvent.setup();
    renderShare({ row: true, onDelete: vi.fn(), outsideButton: true });
    const trigger = screen.getByRole("button", {
      name: "Actions for Checkout · Run #12",
    });
    const outsideButton = screen.getByRole("button", { name: "Outside action" });
    const openShare = async () => {
      await user.click(trigger);
      await user.click(screen.getByRole("menuitem", { name: "Share" }));
      await screen.findByRole("dialog");
    };

    await openShare();
    await user.click(outsideButton);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(outsideButton).toHaveFocus();

    await openShare();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("selects the URL and offers a retry when copying fails", async () => {
    const user = userEvent.setup();
    vi.mocked(copyToClipboard).mockResolvedValue(false);
    renderShare();
    await user.click(screen.getByRole("button", { name: "Share" }));
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(
      await screen.findByRole("button", { name: "Retry copy" }),
    ).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Couldn't copy the project link. Try again.",
    );
    const input = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Link to share",
    });
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
  });

  it("withholds the action when the resource and loaded project differ", () => {
    renderShare({ projectId: "anotherproject1234" });
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
  });
});
