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

  it("does not show ownership information for an editable suite", () => {
    renderHeader(false);

    expect(
      screen.queryByRole("button", { name: "Why can't I edit this suite?" }),
    ).toBeNull();
  });
});
