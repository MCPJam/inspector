import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ToolResultEvidence } from "../ToolResultEvidence";
import {
  measurement,
  variants,
  visibilityRows,
  limitRows,
} from "../tool-result-evidence";

describe("observed tool results", () => {
  it("distinguishes missing submissions from captured absence", () => {
    expect(measurement("structuredContent", variants("cursor")[0]).value).toBe(
      "Not observed",
    );
    expect(measurement("Fallback behavior", variants("cursor")[0]).value).toBe(
      "JSON not observed",
    );
    expect(
      measurement("structuredContent", variants("opencode")[0]).value,
    ).toBe("Absent");
    expect(
      measurement("Fallback behavior", variants("opencode")[0]).value,
    ).toBe("JSON used");
  });

  it("does not carry observations to unmeasured siblings", () => {
    for (const id of [
      "chatgpt-work",
      "chatgpt-ios",
      "claude-code-web",
      "vscode",
      "muse",
      "constructor",
    ]) {
      for (const row of [...visibilityRows, ...limitRows]) {
        expect(measurement(row, variants(id)[0]).value).toBe("Unverified");
      }
    }
  });

  it("separates the Inspector app from the plain lower bound", () => {
    const [plain, app] = variants("mcpjam");
    expect(measurement("Maximum inline output", plain).value).toBe("≥200 KB");
    expect(measurement("Maximum inline output", app).value).toBe("Unverified");
    expect(measurement("Fallback behavior", app).value).toBe("Empty result");
  });

  it("makes all ten measurements focusable in both modes", async () => {
    render(<ToolResultEvidence clients={[{ id: "pi", name: "Pi" }]} />);
    expect(screen.getAllByRole("button")).toHaveLength(20);
    const cell = screen.getByRole("button", {
      name: /Pi · Direct · Maximum inline output · 20.48 KB/,
    });
    cell.focus();
    const tip = await screen.findByRole("tooltip");
    expect(tip).toHaveTextContent(/20,481/);
    expect(tip).toHaveTextContent(/High confidence · 1.10.0 · 13 Dec 2026/);
    expect(screen.getByText("40 KB")).toBeInTheDocument();
  });
});
