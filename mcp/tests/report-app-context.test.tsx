// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { App } from "@modelcontextprotocol/ext-apps";
import { AttachEvidence } from "../src/reports/ui/attach-evidence";
afterEach(cleanup);
it("refreshes and changes selection without restoring removed chat context", async () => {
  const ref = { projectId: "p", reportId: "r", version: 3, findingId: "f" };
  const app: Pick<App, "getHostCapabilities" | "callServerTool" | "updateModelContext"> = {
    getHostCapabilities: () => ({ updateModelContext: { text: {} } }),
    callServerTool: vi.fn(async () => ({
      content: [],
      structuredContent: {
        ...ref,
        uri: "mcpjam-report://projects/p/reports/r/versions/3/findings/f",
        title: "Lookup",
        summary: "A saved finding.",
        observed: "Short evidence.",
        severity: "Major",
      },
    })),
    updateModelContext: vi.fn(async () => ({})),
  };
  const view = render(<AttachEvidence app={app} {...ref} />);
  expect(app.updateModelContext).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Attach this finding to chat" }));
  });
  expect(app.updateModelContext).toHaveBeenCalledTimes(1);
  expect(app.updateModelContext).toHaveBeenCalledWith({
    content: [expect.objectContaining({ type: "text", text: expect.stringContaining("version 3, finding f") })],
  });
  // The composer owns removal. The App must emit nothing while its data is refreshed or replaced.
  view.rerender(<AttachEvidence app={app} {...ref} />);
  view.rerender(<AttachEvidence key="other" app={app} {...ref} findingId="other" />);
  expect(app.updateModelContext).toHaveBeenCalledTimes(1);
  expect(app.callServerTool).toHaveBeenCalledTimes(1);
});
