import type { ReactElement } from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render as renderBare, cleanup, act, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  MrtrElicitationHost,
  __resetMrtrHostElection,
} from "../MrtrElicitationHost";
import { useMrtrElicitationStore } from "@/stores/mrtr-elicitation-store";
import { InspectorPageServices } from "@/test/inspector-page-services";

// The Inspector's services, which read the stores this test drives.
const render = (ui: ReactElement) =>
  renderBare(ui, { wrapper: InspectorPageServices });

/**
 * PR7 (§12.6) — the reused elicitation dialog is now mounted on the chat
 * `Thread` (so it overlays an MCP App whose App-initiated tool call returned
 * `input_required`) IN ADDITION to PR2's per-tab mounts. Multiple hosts can be
 * co-visible; the module-level election must render exactly ONE dialog for a
 * round so co-mounted hosts never stack duplicates.
 */

const FORM_ROUND = {
  type: "mrtr_input_request",
  opId: "op-1",
  roundKey: "op-1:0",
  round: 0,
  serverId: "srv",
  requests: [
    {
      key: "k1",
      mode: "form",
      message: "MRTR_ELECTION_PROMPT",
      requestedSchema: {
        type: "object",
        properties: { name: { type: "string" } },
      },
    },
  ],
  timestamp: new Date().toISOString(),
};

beforeEach(() => {
  __resetMrtrHostElection();
  useMrtrElicitationStore.getState().__reset();
});

afterEach(() => {
  cleanup();
  __resetMrtrHostElection();
  useMrtrElicitationStore.getState().__reset();
});

function ingest(event: unknown) {
  act(() => {
    useMrtrElicitationStore.getState().__ingest(event);
  });
}

describe("MrtrElicitationHost — single-active-dialog election", () => {
  it("renders exactly one dialog when a single host is mounted", () => {
    render(<MrtrElicitationHost />);
    ingest(FORM_ROUND);
    expect(
      document.body.querySelectorAll('[role="dialog"]').length,
    ).toBe(1);
  });

  it("renders exactly one dialog when THREE hosts are co-mounted", () => {
    render(
      <>
        <MrtrElicitationHost />
        <MrtrElicitationHost />
        <MrtrElicitationHost />
      </>,
    );
    ingest(FORM_ROUND);

    // Three hosts share one round; the election collapses them to one dialog.
    expect(
      document.body.querySelectorAll('[role="dialog"]').length,
    ).toBe(1);
    // The leaf element carrying the prompt text renders exactly once — no
    // stacked duplicate dialog bodies.
    const leaves = Array.from(document.body.querySelectorAll("*")).filter(
      (el) => el.textContent === "MRTR_ELECTION_PROMPT" && el.children.length === 0,
    );
    expect(leaves.length).toBe(1);
  });

  it("promotes a survivor when the primary host unmounts", () => {
    // Two independent renders so we can unmount one without the other.
    const first = render(<MrtrElicitationHost />);
    render(<MrtrElicitationHost />);
    ingest(FORM_ROUND);
    expect(document.body.querySelectorAll('[role="dialog"]').length).toBe(1);

    // Unmount the (elected primary) first host — the survivor takes over and
    // still shows exactly one dialog.
    act(() => {
      first.unmount();
    });
    expect(document.body.querySelectorAll('[role="dialog"]').length).toBe(1);
  });

  it("preserves collected answers/index when the primary host is promoted mid-round", () => {
    const TWO_KEY_ROUND = {
      type: "mrtr_input_request",
      opId: "op-2",
      roundKey: "op-2:0",
      round: 0,
      serverId: "srv",
      requests: [
        {
          key: "k1",
          mode: "form",
          message: "MRTR_FIRST_KEY",
          requestedSchema: { type: "object", properties: {} },
        },
        {
          key: "k2",
          mode: "form",
          message: "MRTR_SECOND_KEY",
          requestedSchema: { type: "object", properties: {} },
        },
      ],
      timestamp: new Date().toISOString(),
    };

    const first = render(<MrtrElicitationHost />);
    render(<MrtrElicitationHost />);
    ingest(TWO_KEY_ROUND);

    // First key is showing.
    expect(document.body.textContent).toContain("MRTR_FIRST_KEY");

    // Simulate the user answering the first key: collection advances to index 1
    // in the SHARED store (what `recordAnswer` does for a non-final key).
    act(() => {
      useMrtrElicitationStore
        .getState()
        .setCollection("op-2:0", 1, { k1: { action: "accept" } });
    });
    expect(document.body.textContent).toContain("MRTR_SECOND_KEY");

    // Unmount the elected primary mid-round; the survivor takes over and must
    // resume on the SECOND key — not restart at the first (regression guard).
    act(() => {
      first.unmount();
    });
    expect(document.body.querySelectorAll('[role="dialog"]').length).toBe(1);
    expect(document.body.textContent).toContain("MRTR_SECOND_KEY");
    expect(document.body.textContent).not.toContain("MRTR_FIRST_KEY");
  });

  it("shows no dialog when there is no active round", () => {
    render(
      <>
        <MrtrElicitationHost />
        <MrtrElicitationHost />
      </>,
    );
    expect(document.body.querySelectorAll('[role="dialog"]').length).toBe(0);
  });
});


it("renders an extended manual form and keeps zero/false on submission", async () => {
  const respond = vi.spyOn(useMrtrElicitationStore.getState(), "respond").mockResolvedValue();
  render(<MrtrElicitationHost />);
  ingest({ ...FORM_ROUND, requests: [{
    key: "review", mode: "form", message: "Manual extended review", pluginForm: true,
    requestedSchema: { type: "object", properties: {
      revision: { type: "integer", title: "Revision", default: 0 },
      approved: { type: "boolean", title: "Approved", default: false },
    }, required: ["revision", "approved"] },
  }] });
  expect(screen.getByLabelText(/Revision/)).toHaveValue(0);
  fireEvent.click(screen.getByRole("button", { name: /^Accept$/i }));
  await waitFor(() => expect(respond).toHaveBeenCalledWith("op-1", {
    review: { action: "accept", content: { revision: 0, approved: false } },
  }));
  respond.mockRestore();
});
