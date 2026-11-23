import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkJoinedNotice } from "../WorkJoinedNotice";

const JOINED = { organizationId: "org_acme", name: "Acme" };

describe("WorkJoinedNotice", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => consoleError.mockRestore());

  it("says where the projects are", () => {
    render(
      <WorkJoinedNotice
        joined={JOINED}
        personalOrganizationName="Jo's Org"
        onDismiss={vi.fn(() => Promise.resolve())}
      />,
    );
    expect(screen.getByText("You joined Acme (Work)")).toBeVisible();
    expect(
      screen.getByText(
        "Projects in Acme (Work) are below. Your other projects stay in Jo's Org (Personal).",
      ),
    ).toBeVisible();
  });

  it("hides at once on × and dismisses once", () => {
    // Still waiting on the server when the notice has already gone.
    const dismiss = vi.fn<(id: string, card: string) => Promise<void>>(
      () => new Promise(() => undefined),
    );
    render(
      <WorkJoinedNotice
        joined={JOINED}
        personalOrganizationName={null}
        onDismiss={() => dismiss(JOINED.organizationId, "joined")}
      />,
    );
    expect(
      screen.getByText(/stay in your Personal organization\.$/),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("You joined Acme (Work)")).toBeNull();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith("org_acme", "joined");
  });

  it("logs a failed dismissal and stays hidden", async () => {
    render(
      <WorkJoinedNotice
        joined={JOINED}
        personalOrganizationName="Jo's Org"
        onDismiss={() => Promise.reject(new Error("offline"))}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(consoleError).toHaveBeenCalled());
    expect(screen.queryByText("You joined Acme (Work)")).toBeNull();
  });
});
