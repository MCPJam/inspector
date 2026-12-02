import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import userEvent from "@testing-library/user-event";
import { RunCliVersionNotice } from "../run-cli-version-notice";

afterEach(cleanup);

describe("run CLI version notice", () => {
  it("keeps the warning concise and the report details collapsed initially", () => {
    render(
      <RunCliVersionNotice
        run={{ launcher: { kind: "cli", version: "6.0.1" } }}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Update your CLI for more detailed reports",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This run used CLI 6.0.1. Update and rerun for more report details.",
    );
    expect(screen.getByRole("button", { name: "More info" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByText(/Local reports/)).not.toBeInTheDocument();
    expect(
      screen.queryByText("npm install -g @mcpjam/cli@latest"),
    ).not.toBeInTheDocument();
  });

  it("reveals upgrade details on click and toggles them with the keyboard", async () => {
    const user = userEvent.setup();
    render(
      <RunCliVersionNotice
        run={{ launcher: { kind: "cli", version: "6.0.1" } }}
      />,
    );
    const trigger = screen.getByRole("button", { name: "More info" });
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const updateLabel = screen.getByText("Update using");
    const command = screen.getByText("npm install -g @mcpjam/cli@latest");
    const ciGuidance = screen.getByText(/In CI, remove an older pin or set/);
    expect(updateLabel).toBeVisible();
    expect(command).toBeVisible();
    expect(screen.getByText("cli-version: '6'")).toBeVisible();
    expect(screen.queryByText(/Local reports/)).not.toBeInTheDocument();
    for (const [first, second] of [
      [updateLabel, command],
      [command, ciGuidance],
    ]) {
      expect(
        first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    await user.keyboard("{Enter}");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/Local reports/)).not.toBeInTheDocument();
    await user.keyboard(" ");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("npm install -g @mcpjam/cli@latest")).toBeVisible();
  });

  it.each([undefined, "", "unknown", "6.4.1", "6.4.4", "7.0.0"])(
    "stays quiet for unknown or supported CLI %s",
    (version) => {
      render(
        <RunCliVersionNotice run={{ launcher: { kind: "cli", version } }} />,
      );
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    },
  );

  it("does not treat another program's version as the CLI version", () => {
    render(
      <RunCliVersionNotice
        run={{ launcher: { kind: "mcp", client: "agent", version: "1.0.0" } }}
      />,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
