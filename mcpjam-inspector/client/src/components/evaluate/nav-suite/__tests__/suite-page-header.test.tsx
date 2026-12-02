import { describe, expect, it, vi } from "vitest";
import { fireEvent } from "@testing-library/react";
import { renderWithProviders, screen, userEvent } from "@/test";
import { SuitePageHeader } from "../suite-page-header";

const OWNERSHIP_INFO_COPY =
  "This suite’s settings are managed outside the app and are read-only here. " +
  "Update the source that defines the suite, or duplicate it to edit a copy.";

function renderHeader(ciLocked: boolean, onDuplicate = vi.fn()) {
  return renderWithProviders(
    <SuitePageHeader
      name="Doxo sign-in checks"
      pills={null}
      ciLocked={ciLocked}
      onDuplicate={onDuplicate}
      cancel={null}
      runBlockedReason={null}
      runBusy={false}
      onRun={vi.fn()}
    />,
  );
}

describe("SuitePageHeader ownership info", () => {
  it("explains read-only settings and how to edit a copy", async () => {
    renderHeader(true);

    const info = screen.getByRole("button", {
      name: "Why can't I edit this suite?",
    });
    await userEvent.setup().tab();
    expect(info).toHaveFocus();

    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      OWNERSHIP_INFO_COPY,
    );
    expect(screen.getByTestId("suite-detail-duplicate-to-edit")).toBeTruthy();
  });

  it("opens the explanation when the info button is tapped", async () => {
    renderHeader(true);

    const info = screen.getByRole("button", {
      name: "Why can't I edit this suite?",
    });
    fireEvent.pointerDown(info, { pointerType: "touch" });
    fireEvent.pointerUp(info, { pointerType: "touch" });
    fireEvent(
      info,
      new PointerEvent("click", {
        bubbles: true,
        cancelable: true,
        pointerType: "touch",
      }),
    );

    expect(await screen.findByRole("dialog")).toHaveTextContent(
      OWNERSHIP_INFO_COPY,
    );
  });

  it("keeps the header tab order after opening the explanation with Enter", async () => {
    const user = userEvent.setup();
    renderHeader(true);

    const info = screen.getByRole("button", {
      name: "Why can't I edit this suite?",
    });
    const duplicate = screen.getByTestId("suite-detail-duplicate-to-edit");

    await user.tab();
    expect(info).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      OWNERSHIP_INFO_COPY,
    );
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    await user.tab();
    expect(duplicate).toHaveFocus();
    await user.tab({ shift: true });
    expect(info).toHaveFocus();
  });

  it("keeps the explanation as the trigger's accessible description when open", async () => {
    const user = userEvent.setup();
    renderHeader(true);

    const info = screen.getByRole("button", {
      name: "Why can't I edit this suite?",
    });
    await user.tab();
    expect(info).toHaveFocus();
    expect(info).toHaveAccessibleDescription(OWNERSHIP_INFO_COPY);
    const descriptionId = info.getAttribute("aria-describedby");

    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      OWNERSHIP_INFO_COPY,
    );
    expect(info).toHaveFocus();
    expect(info.getAttribute("aria-describedby")).toBe(descriptionId);
    expect(info).toHaveAccessibleDescription(OWNERSHIP_INFO_COPY);
  });

  it("closes the explanation with Escape and restores focus", async () => {
    const user = userEvent.setup();
    renderHeader(true);

    const info = screen.getByRole("button", {
      name: "Why can't I edit this suite?",
    });
    await user.tab();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      OWNERSHIP_INFO_COPY,
    );

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(info).toHaveFocus();
  });

  it("does not show ownership information for an editable suite", () => {
    renderHeader(false);

    expect(
      screen.queryByRole("button", { name: "Why can't I edit this suite?" }),
    ).toBeNull();
  });
});
