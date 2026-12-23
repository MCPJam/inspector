import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import type { SharingOperation } from "@/hooks/use-sign-in-sharing";
import { SignInSharingControl } from "../SignInSharingControl";

function mount(operation: SharingOperation) {
  const onChange = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(
    <SignInSharingControl
      connectionId="b"
      name="Support"
      operation={operation}
      onChange={onChange}
      onClose={onClose}
    />,
  );
  return { onChange, onClose };
}

describe("SignInSharingControl", () => {
  afterEach(cleanup);

  it("names the account and keeps it private on cancel", async () => {
    const user = userEvent.setup();
    const { onChange, onClose } = mount("share");
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveAccessibleName("Share Support with this project?");
    expect(dialog).toHaveTextContent("All project members");
    expect(dialog).toHaveTextContent("Local runs stay off");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each([
    ["share", "Share with project", /save it in evals/],
    ["unshare", "Stop sharing", /You keep your account/],
    ["allowLocal", "Allow local runs", /If you stop sharing, existing sign-ins work until they expire/],
    ["denyLocal", "Stop local runs", /Tokens already sent/],
  ] as const)("confirms %s separately", async (operation, label, notice) => {
    const user = userEvent.setup();
    const { onChange, onClose } = mount(operation);
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveAccessibleName(/Support/);
    expect(dialog).toHaveTextContent(notice);
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: label }));
    expect(onChange).toHaveBeenCalledWith("b", operation);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it.each([
    [
      new ConvexError({
        code: "FORBIDDEN",
        message: "Only project admins can share.",
      }),
      "Only project admins can share.",
    ],
    [
      new Error("[Request ID: 0123456789abcdef] Server Error"),
      "Couldn't share this account. Try again.",
    ],
  ])("keeps a failed change open to retry", async (failure, message) => {
    const user = userEvent.setup();
    const { onChange, onClose } = mount("share");
    onChange.mockRejectedValueOnce(failure);
    const button = screen.getByRole("button", { name: "Share with project" });
    await user.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByText(/Request ID/)).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await user.click(button);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
