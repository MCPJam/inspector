import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CopyValueButton } from "../CopyValueButton";

const copyToClipboard = vi.hoisted(() => vi.fn(async () => true));

vi.mock("@/lib/clipboard", () => ({ copyToClipboard }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }));

describe("CopyValueButton", () => {
  it("renders an optional visible label while keeping the copy action", async () => {
    const user = userEvent.setup();
    render(
      <CopyValueButton
        value='{"answer":42}'
        subject="full payload"
        label="Copy JSON"
      />,
    );

    expect(screen.getByText("Copy JSON")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy full payload" }));

    expect(copyToClipboard).toHaveBeenCalledWith('{"answer":42}');
    expect(screen.getByText("Copied")).toBeInTheDocument();
  });
});
