import { useState } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectMovePreview } from "@/hooks/useProjectMoves";

const reportCaught = vi.hoisted(() => vi.fn());
vi.mock("@/lib/error-reporting", () => ({ reportCaught }));

import { MoveToWorkDialog } from "../MoveToWorkDialog";

const PREVIEW: ProjectMovePreview = {
  from: { organizationId: "org_sam", name: "Sam's Org" },
  to: { organizationId: "org_acme", name: "Acme", domain: "acme.com" },
  projects: [
    { projectId: "p_visual", name: "Visual Pilot", selected: true },
    { projectId: "p_excalidraw", name: "Excalidraw demo", selected: true },
  ],
  collaborators: {
    members: 1,
    guests: 1,
    guestEmails: ["dana@partner.example"],
  },
  remainingProjects: 0,
  running: false,
};

/** The server's answer for the ticked ids: Dana is a guest on Excalidraw demo only. */
function answerFor(ids: string[]): ProjectMovePreview {
  const dana = ids.includes("p_excalidraw");
  return {
    ...PREVIEW,
    collaborators: {
      members: ids.length ? 1 : 0,
      guests: dana ? 1 : 0,
      guestEmails: dana ? ["dana@partner.example"] : [],
    },
    remainingProjects: PREVIEW.projects.length - ids.length,
  };
}

function deferred() {
  let resolve!: (moveId: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderDialog(start = vi.fn<(ids: string[]) => Promise<string>>()) {
  const onOpenChange = vi.fn();
  function Harness() {
    const [open, setOpen] = useState(true);
    const [counts, setCounts] = useState<ProjectMovePreview>(PREVIEW);
    return (
      <MoveToWorkDialog
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next);
          setOpen(next);
        }}
        preview={PREVIEW}
        counts={counts}
        onTickedChange={(ids) => setCounts(answerFor(ids))}
        start={start}
      />
    );
  }
  render(<Harness />);
  return { start, onOpenChange };
}

const moveButton = (name: string | RegExp = /^Move \d/) =>
  screen.getByRole("button", { name });
const reviewBox = () =>
  screen.getByRole("checkbox", {
    name: "I reviewed what moves from Sam's Org (Personal) to Acme (Work).",
  });
const row = (label: string) => screen.getByText(label).parentElement!;

beforeEach(() => reportCaught.mockReset());

describe("MoveToWorkDialog", () => {
  it("opens with every project ticked, the review box unticked and Move disabled", () => {
    renderDialog();
    expect(
      screen.getByRole("dialog", {
        name: "Review what moves from Sam's Org (Personal) to Acme (Work)",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Ticked projects move to Acme (Work). Projects you leave unticked stay in Sam's Org (Personal).",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "Visual Pilot" }),
    ).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Excalidraw demo" }),
    ).toBeChecked();
    expect(reviewBox()).not.toBeChecked();
    expect(moveButton("Move 2 projects")).toBeDisabled();
  });

  it("reads the review rows, with D51's plan and credits line", () => {
    renderDialog();
    expect(row("From")).toHaveTextContent("FromSam's Org (Personal)");
    expect(row("Collaborators")).toHaveTextContent(
      "1 member keeps their access",
    );
    expect(row("Guests")).toHaveTextContent(
      "1 guest stays a guest (dana@partner.example)",
    );
    expect(row("Plan, credits")).toHaveTextContent(
      "Stay with Sam's Org (Personal). Moved projects use Acme (Work)'s plan and credits from the move on.",
    );
    expect(row("Afterward")).toHaveTextContent(
      "Sam's Org (Personal) stays, with 0 projects",
    );
    expect(row("Move back")).toHaveTextContent(
      "Available for 7 days in General settings",
    );
  });

  it("enables Move once reviewed, and shows the answer for the ticked ids", () => {
    renderDialog();
    fireEvent.click(reviewBox());
    expect(moveButton("Move 2 projects")).toBeEnabled();

    fireEvent.click(screen.getByRole("checkbox", { name: "Excalidraw demo" }));
    expect(moveButton("Move 1 project")).toBeEnabled();
    expect(row("Afterward")).toHaveTextContent(
      "Sam's Org (Personal) stays, with 1 project",
    );
    expect(row("Guests")).toHaveTextContent("No guests");

    fireEvent.click(screen.getByRole("checkbox", { name: "Visual Pilot" }));
    expect(moveButton("Move 0 projects")).toBeDisabled();
    expect(row("Collaborators")).toHaveTextContent("Only you");
  });

  it("keeps the last answer while the next one loads", () => {
    const onTickedChange = vi.fn();
    const { rerender } = render(
      <MoveToWorkDialog
        open
        onOpenChange={vi.fn()}
        preview={PREVIEW}
        counts={answerFor(["p_visual"])}
        onTickedChange={onTickedChange}
        start={vi.fn()}
      />,
    );
    rerender(
      <MoveToWorkDialog
        open
        onOpenChange={vi.fn()}
        preview={PREVIEW}
        counts={undefined}
        onTickedChange={onTickedChange}
        start={vi.fn()}
      />,
    );
    expect(row("Afterward")).toHaveTextContent("stays, with 1 project");
  });

  it("sends only the ticked ids, disables both buttons while it runs, and closes on success", async () => {
    const call = deferred();
    const { start, onOpenChange } = renderDialog(vi.fn(() => call.promise));
    fireEvent.click(screen.getByRole("checkbox", { name: "Excalidraw demo" }));
    fireEvent.click(reviewBox());
    fireEvent.click(moveButton("Move 1 project"));

    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(["p_visual"]);
    expect(moveButton("Move 1 project")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();

    await act(async () => call.resolve("move_1"));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("stays open with the failure line when start rejects, and lets them try again", async () => {
    const call = deferred();
    const { onOpenChange } = renderDialog(vi.fn(() => call.promise));
    fireEvent.click(reviewBox());
    fireEvent.click(moveButton("Move 2 projects"));
    await act(async () => call.reject(new Error("MOVE_ALREADY_RUNNING")));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn't move the projects. Nothing changed. Try again.",
    );
    expect(moveButton("Move 2 projects")).toBeEnabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(reportCaught).toHaveBeenCalledWith(expect.any(Error), {
      source: "move_to_work_start",
    });
  });

  it("closes from Cancel without a call", () => {
    const { start, onOpenChange } = renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(start).not.toHaveBeenCalled();
  });
});
