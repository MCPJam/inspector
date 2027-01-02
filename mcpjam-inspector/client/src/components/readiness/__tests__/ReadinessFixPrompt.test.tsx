import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlacedFinding } from "@mcpjam/sdk/browser";
import { CheckResult } from "../McpjamChecks";
import { finding } from "./openai-fixtures";

const clipboard = vi.hoisted(() => ({ copyToClipboard: vi.fn() }));
vi.mock("@/lib/clipboard", () => clipboard);
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast }));

const entry: PlacedFinding = {
  finding: finding("claude.tools.free-string-operation-parameter", "violated", {
    title: "No tool dispatches on an unconstrained operation string",
    class: "recommended",
    remediation: "Constrain these operation parameters to an enum.",
    details: {
      tools: [
        { name: "calendar", parameter: "action", unrelated: "omit this" },
      ],
    },
  }),
  evidenceStatus: "established",
  step: "tools",
};

function show(result: PlacedFinding) {
  render(
    <ul>
      <CheckResult entry={result} />
    </ul>,
  );
}

describe("copying a Readiness fix prompt", () => {
  beforeEach(() => vi.clearAllMocks());

  it("copies the Claude check, exact affected parameter, fix and verification step", async () => {
    clipboard.copyToClipboard.mockResolvedValue(true);
    show(entry);
    await userEvent.click(
      screen.getByRole("button", { name: "Copy fix prompt" }),
    );
    const [prompt] = clipboard.copyToClipboard.mock.calls[0];
    expect(prompt).toContain(entry.finding.title);
    expect(prompt).toContain("calendar (parameter action)");
    expect(prompt).toContain(entry.finding.remediation);
    expect(prompt).toContain("rerun this Claude Readiness check");
    expect(prompt).not.toContain("omit this");
    expect(screen.getByRole("button", { name: "Copied" })).toBeVisible();
  });

  it("keeps the named ChatGPT tool in the prompt and reports a clipboard failure", async () => {
    clipboard.copyToClipboard.mockResolvedValue(false);
    const remediation =
      "Describe every tool; these have no description: search.";
    show({
      ...entry,
      finding: finding("openai.tools.descriptions", "violated", {
        remediation,
      }),
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Copy fix prompt" }),
    );
    expect(clipboard.copyToClipboard).toHaveBeenCalledWith(
      expect.stringContaining(remediation),
    );
    expect(toast.error).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });

  it.each<PlacedFinding>([
    { ...entry, evidenceStatus: "stale" },
    { ...entry, evidenceStatus: "inconclusive" },
    { ...entry, finding: { ...entry.finding, status: "satisfied" } },
    { ...entry, finding: { ...entry.finding, details: undefined } },
    { ...entry, finding: finding("claude.endpoint.reachable", "violated") },
  ])(
    "withholds the action when a specific edit cannot be justified",
    (result) => {
      show(result);
      expect(
        screen.queryByRole("button", { name: "Copy fix prompt" }),
      ).toBeNull();
    },
  );
});
