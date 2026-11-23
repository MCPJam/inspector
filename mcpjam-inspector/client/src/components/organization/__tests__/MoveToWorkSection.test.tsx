import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Organization } from "@/hooks/useOrganizations";
import type { ProjectMove, ProjectMovePreview } from "@/hooks/useProjectMoves";

const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast }));
const reportCaught = vi.hoisted(() => vi.fn());
vi.mock("@/lib/error-reporting", () => ({ reportCaught }));
const navigation = vi.hoisted(() => ({
  navigate: vi.fn(),
  search: "",
}));
vi.mock("@/lib/app-navigation", () => ({
  useAppNavigate: () => navigation.navigate,
  useCurrentLocationParts: () => ({
    pathname: "/organizations/org_sam",
    search: navigation.search,
    hash: "",
  }),
}));
const data = vi.hoisted(() => ({
  organizations: [] as Organization[],
  preview: undefined as ProjectMovePreview | null | undefined,
  latest: undefined as ProjectMove | null | undefined,
  queried: [] as unknown[],
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useConvexAuth: () => ({ isAuthenticated: true }),
    useQuery: (ref: never, args: unknown) => {
      data.queried.push(args);
      if (args === "skip") return undefined;
      return getFunctionName(ref) === "projectMoves:preview"
        ? data.preview
        : data.latest;
    },
    useMutation: () => vi.fn(),
  };
});
vi.mock("@/hooks/useOrganizations", () => ({
  useOrganizationQueries: () => ({ sortedOrganizations: data.organizations }),
}));

import { MoveToWorkPanel, MoveToWorkSection } from "../MoveToWorkSection";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 10, 23, 12).getTime();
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
const MOVE: ProjectMove = {
  moveId: "move_1",
  status: "done",
  fromOrganizationId: "org_sam",
  toOrganizationId: "org_acme",
  projects: [
    { projectId: "p_visual", name: "Visual Pilot" },
    { projectId: "p_excalidraw", name: "Excalidraw demo" },
  ],
  remainingProjects: 0,
  moveBackUntil: NOW + 7 * DAY,
  failureMessage: null,
};
const MOVE_LABEL = "Move Sam's Org (Personal) to Acme (Work)…";
const DESCRIPTION =
  "Pick which projects in Sam's Org (Personal) move into Acme (Work), the Work organization for acme.com. You can move them back for 7 days. Only the owner of Acme (Work) can do this, from their own Personal organization.";

function renderPanel(
  overrides: Partial<Parameters<typeof MoveToWorkPanel>[0]> = {},
) {
  const props = {
    preview: PREVIEW,
    latest: null,
    now: NOW,
    start: vi.fn(async () => "move_1"),
    moveBack: vi.fn(async () => {}),
    ...overrides,
  };
  return { ...render(<MoveToWorkPanel {...props} />), props };
}

beforeEach(() => {
  toast.error.mockReset();
  reportCaught.mockReset();
  navigation.navigate.mockReset();
  navigation.search = "";
});

describe("MoveToWorkPanel", () => {
  it("shows the description and the Move button by default", () => {
    renderPanel();
    expect(
      screen.getByRole("heading", { name: "Move Personal Org to Work Org" }),
    ).toBeInTheDocument();
    expect(screen.getByText(DESCRIPTION)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: MOVE_LABEL })).toBeEnabled();
  });

  it("drops the domain clause when the preview has no domain", () => {
    renderPanel({
      preview: { ...PREVIEW, to: { ...PREVIEW.to, domain: undefined } },
    });
    expect(
      screen.getByText(/move into Acme \(Work\)\. You can move them back/),
    ).toBeInTheDocument();
  });

  it("opens the review dialog, and reopens it fresh after Cancel", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: MOVE_LABEL }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Visual Pilot" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: MOVE_LABEL }));
    expect(
      screen.getByRole("checkbox", { name: "Visual Pilot" }),
    ).toBeChecked();
    expect(
      screen.getByRole("button", { name: "Move 2 projects" }),
    ).toBeDisabled();
  });

  it("disables Move while a move started elsewhere runs", () => {
    renderPanel({ preview: { ...PREVIEW, running: true } });
    expect(screen.getByRole("button", { name: MOVE_LABEL })).toBeDisabled();
  });

  it("shows Moving with role status and no button while the move runs (D49)", () => {
    renderPanel({
      latest: { ...MOVE, status: "running", moveBackUntil: null },
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Moving 2 projects" +
        "Visual Pilot and Excalidraw demo open read-only until the move finishes.",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows Moving back with no button", () => {
    renderPanel({ latest: { ...MOVE, status: "moving_back" } });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Moving 2 projects back" +
        "Visual Pilot and Excalidraw demo open read-only until they are back in Sam's Org (Personal).",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers Move back for 7 days after a move (T7)", async () => {
    const { props } = renderPanel({ latest: MOVE });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Your new Work organization is ready" +
        "Visual Pilot and Excalidraw demo are in Acme (Work) now, with their collaborators. Sam's Org (Personal) stays, with 0 projects. You can move them back for 7 days.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Move back" }));
    expect(props.moveBack).toHaveBeenCalledTimes(1);
    expect(props.moveBack).toHaveBeenCalledWith("move_1");
    expect(screen.getByRole("button", { name: "Move back" })).toBeDisabled();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Move back" })).toBeEnabled(),
    );
  });

  it("hides Move back once the 7 days pass", () => {
    renderPanel({ latest: MOVE, now: NOW + 7 * DAY });
    expect(screen.queryByRole("button", { name: "Move back" })).toBeNull();
    expect(screen.getByText(DESCRIPTION)).toBeInTheDocument();
  });

  it("shows Moved back right after Move back, and the default on a later visit", async () => {
    const { rerender, props } = renderPanel({ latest: MOVE });
    fireEvent.click(screen.getByRole("button", { name: "Move back" }));
    await act(async () => {});
    const back = { ...MOVE, status: "moved_back" as const };
    rerender(<MoveToWorkPanel {...props} latest={back} />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Projects moved back" +
        "Visual Pilot and Excalidraw demo are back in Sam's Org (Personal), with their collaborators.",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();

    renderPanel({ latest: back });
    expect(screen.getAllByText(DESCRIPTION)).toHaveLength(1);
  });

  it("toasts when Move back fails", async () => {
    renderPanel({
      latest: MOVE,
      moveBack: vi.fn(async () => {
        throw new Error("MOVE_BACK_UNAVAILABLE");
      }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Move back" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't move the projects back. Nothing changed. Try again.",
      ),
    );
    expect(reportCaught).toHaveBeenCalledWith(expect.any(Error), {
      source: "move_to_work_move_back",
    });
    expect(screen.getByRole("button", { name: "Move back" })).toBeEnabled();
  });

  it("shows a failed move above the default body", () => {
    renderPanel({
      latest: { ...MOVE, status: "failed", moveBackUntil: null },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn't move the projects" + "Nothing changed. Try again.",
    );
    expect(screen.getByText(DESCRIPTION)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: MOVE_LABEL })).toBeEnabled();
  });

  it("shows the server's failure message when there is one", () => {
    renderPanel({
      latest: {
        ...MOVE,
        status: "failed",
        failureMessage: "A project changed while it moved. Nothing changed.",
      },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "A project changed while it moved. Nothing changed.",
    );
  });

  it("reads one project in the singular", () => {
    renderPanel({
      latest: {
        ...MOVE,
        projects: [MOVE.projects[0]],
        remainingProjects: 1,
      },
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Visual Pilot is in Acme (Work) now, with its collaborators. Sam's Org (Personal) stays, with 1 project. You can move it back for 7 days.",
    );
  });

  it("names three, then four or more projects", () => {
    const project = (name: string) => ({ projectId: name, name });
    const { rerender, props } = renderPanel({
      latest: {
        ...MOVE,
        status: "running",
        projects: ["A", "B", "C"].map(project),
      },
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "A, B and C open read-only",
    );
    rerender(
      <MoveToWorkPanel
        {...props}
        latest={{
          ...MOVE,
          status: "running",
          projects: ["A", "B", "C", "D"].map(project),
        }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "A, B and 2 more projects open read-only",
    );
  });

  it("opens the dialog from the deep link and drops the param when it closes", () => {
    const onOpened = vi.fn();
    const { rerender, props } = renderPanel({ openOnMount: true, onOpened });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    rerender(<MoveToWorkPanel {...props} openOnMount onOpened={onOpened} />);
    expect(onOpened).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onOpened).toHaveBeenCalledTimes(1);
  });

  it("does not open from the deep link while moving", () => {
    const onOpened = vi.fn();
    renderPanel({
      openOnMount: true,
      onOpened,
      latest: { ...MOVE, status: "running" },
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onOpened).not.toHaveBeenCalled();
  });
});

describe("MoveToWorkSection", () => {
  const personal: Organization = {
    _id: "org_sam",
    name: "Sam's Org",
    createdBy: "user_sam",
    createdAt: 1,
    updatedAt: 1,
    kind: "personal",
    myRole: "owner",
  };
  const acme: Organization = {
    ...personal,
    _id: "org_acme",
    name: "Acme",
    kind: "work",
  };

  beforeEach(() => {
    data.organizations = [personal, acme];
    data.preview = PREVIEW;
    data.latest = null;
    data.queried = [];
  });

  it("shows the section to the owner of the company's Work organization", () => {
    render(<MoveToWorkSection organization={personal} isOwner />);
    expect(
      screen.getByRole("button", { name: MOVE_LABEL }),
    ).toBeInTheDocument();
  });

  it("renders nothing, and asks nothing, when the viewer is not the owner (D41)", () => {
    const { container } = render(
      <MoveToWorkSection organization={personal} isOwner={false} />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(data.queried.every((args) => args === "skip")).toBe(true);
  });

  it("renders nothing without an owned Work organization", () => {
    data.organizations = [personal, { ...acme, myRole: "admin" }];
    const { container } = render(
      <MoveToWorkSection organization={personal} isOwner />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when preview is null or still loading", () => {
    data.preview = null;
    const { container, rerender } = render(
      <MoveToWorkSection organization={personal} isOwner />,
    );
    expect(container).toBeEmptyDOMElement();
    data.preview = undefined;
    rerender(<MoveToWorkSection organization={personal} isOwner />);
    expect(container).toBeEmptyDOMElement();
  });

  it("opens from ?move=review and drops only that param with a replace", () => {
    navigation.search = "?move=review&tab=general";
    render(<MoveToWorkSection organization={personal} isOwner />);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(navigation.navigate).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(navigation.navigate).toHaveBeenCalledWith(
      "/organizations/org_sam?tab=general",
      { replace: true },
    );
  });
});
