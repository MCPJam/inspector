import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AppRouteReactContext } from "@/lib/app-route-context";
import { copyToClipboard } from "@/lib/clipboard";
import {
  ProjectLinkRowMenu,
  ProjectLinkShareButton,
} from "../project-link-share";

vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: vi.fn() }));

const target = {
  projectId: "projectsource1234",
  resourceName: "Checkout · Run #12",
  path: "/evaluate/suite/checkout/runs/run-12",
};

function renderShare({ row = false, projectId = target.projectId } = {}) {
  return render(
    <AppRouteReactContext.Provider
      value={{
        activeProject: { sharedProjectId: projectId, name: "Commerce" },
        isAuthenticated: true,
        workOsUser: { id: "user" },
      }}
    >
      {row ? (
        <ProjectLinkRowMenu target={target} />
      ) : (
        <ProjectLinkShareButton target={target} />
      )}
    </AppRouteReactContext.Provider>,
  );
}

describe("project sharing", () => {
  it("copies the selected row link, resets feedback and restores focus", async () => {
    const user = userEvent.setup();
    vi.mocked(copyToClipboard).mockResolvedValue(true);
    renderShare({ row: true });
    const trigger = screen.getByRole("button", {
      name: "Actions for Checkout · Run #12",
    });

    async function openShare() {
      await user.click(trigger);
      await user.click(screen.getByRole("menuitem", { name: "Share" }));
      await screen.findByRole("dialog", { name: "Share Checkout · Run #12" });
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
