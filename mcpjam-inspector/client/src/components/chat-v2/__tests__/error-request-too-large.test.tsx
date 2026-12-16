import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ErrorBox } from "../error";
import { formatErrorMessage } from "../shared/chat-helpers";
import { REQUEST_BODY_TOO_LARGE_CODE } from "@/lib/chat-request-too-large";

describe("request_body_too_large error formatting and ErrorBox", () => {
  it("normalizes the typed 413 envelope and keeps raw details for diagnostics", () => {
    const raw = JSON.stringify({
      code: "request_body_too_large",
      message: "Chat request body exceeds 5MB limit",
      error: "Chat request body exceeds 5MB limit",
      limitBytes: 5 * 1024 * 1024,
      isRetryable: false,
    });

    const formatted = formatErrorMessage(new Error(raw));
    expect(formatted).toMatchObject({
      code: REQUEST_BODY_TOO_LARGE_CODE,
      isRetryable: false,
    });
    expect(formatted?.message).not.toContain("5MB limit");
    expect(formatted?.details).toContain("5242880");
  });

  it("normalizes legacy 1MB body-limit errors", () => {
    const raw = JSON.stringify({
      code: "VALIDATION_ERROR",
      message: "Request body exceeds 1MB limit",
      error: "Request body exceeds 1MB limit",
    });

    const formatted = formatErrorMessage(new Error(raw));
    expect(formatted).toMatchObject({
      code: REQUEST_BODY_TOO_LARGE_CODE,
      isRetryable: false,
    });
    expect(formatted?.message).not.toContain("1MB limit");
  });

  it("offers Edit message and Start new chat when the latest prompt caused the refusal", () => {
    const onEditLastMessage = vi.fn();
    const onResetChat = vi.fn();

    render(
      <ErrorBox
        code={REQUEST_BODY_TOO_LARGE_CODE}
        message="This chat and its tool results exceed the chat size limit."
        errorDetails={JSON.stringify({
          code: "request_body_too_large",
          limitBytes: 5 * 1024 * 1024,
        })}
        requestTooLargeHistoryExceeded={false}
        onEditLastMessage={onEditLastMessage}
        onResetChat={onResetChat}
      />,
    );

    const alert = screen.getByTestId("chat-error-request-too-large");
    expect(alert).toHaveTextContent(
      "Couldn't send because the request is too large",
    );
    expect(alert).toHaveTextContent("5 MB chat size limit");
    expect(alert).toHaveTextContent("Shorten it or remove large attachments");
    expect(alert).not.toHaveTextContent("Request body exceeds");

    fireEvent.click(screen.getByRole("button", { name: "Edit message" }));
    expect(onEditLastMessage).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Start new chat" }));
    expect(onResetChat).toHaveBeenCalledTimes(1);
  });

  it("hides Edit message when prior history already exceeds the limit", () => {
    const onEditLastMessage = vi.fn();
    const onResetChat = vi.fn();

    render(
      <ErrorBox
        code={REQUEST_BODY_TOO_LARGE_CODE}
        message="This chat and its tool results exceed the chat size limit."
        requestTooLargeHistoryExceeded={true}
        onEditLastMessage={onEditLastMessage}
        onResetChat={onResetChat}
      />,
    );

    const alert = screen.getByTestId("chat-error-request-too-large");
    expect(alert).toHaveTextContent(
      "Couldn't send because the request is too large",
    );
    expect(alert).toHaveTextContent(
      "Edit an earlier message or start a new chat to continue.",
    );
    expect(
      screen.queryByRole("button", { name: "Edit message" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Start new chat" }),
    ).toBeInTheDocument();
  });
});
