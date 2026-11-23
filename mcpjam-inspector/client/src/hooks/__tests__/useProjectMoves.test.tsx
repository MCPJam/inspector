import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Organization } from "@/hooks/useOrganizations";
import type { ProjectMove, ProjectMovePreview } from "../useProjectMoves";

const convex = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  calls: [] as Array<{ name: string; args: unknown }>,
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: unknown) => {
      const name = getFunctionName(ref);
      convex.calls.push({ name, args });
      return args === "skip" ? undefined : convex.answers.get(name);
    },
    useMutation: (ref: never) => {
      const name = getFunctionName(ref);
      if (!convex.mutations.has(name)) convex.mutations.set(name, vi.fn());
      return convex.mutations.get(name);
    },
  };
});

import {
  countsFor,
  moveTargetOf,
  moveViewOf,
  useMovePreviewFor,
  useProjectMoves,
} from "../useProjectMoves";

function org(overrides: Partial<Organization>): Organization {
  return {
    _id: "org_other",
    name: "Other",
    createdBy: "user_sam",
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

const PERSONAL = org({
  _id: "org_sam",
  name: "Sam's Org",
  kind: "personal",
  myRole: "owner",
});
const ACME = org({
  _id: "org_acme",
  name: "Acme",
  kind: "work",
  myRole: "owner",
});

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

const DONE: ProjectMove = {
  moveId: "move_1",
  status: "done",
  fromOrganizationId: "org_sam",
  toOrganizationId: "org_acme",
  projects: [{ projectId: "p_visual", name: "Visual Pilot" }],
  remainingProjects: 1,
  moveBackUntil: 1_000,
  failureMessage: null,
};

beforeEach(() => {
  convex.answers.clear();
  convex.calls.length = 0;
  convex.mutations.clear();
});

describe("moveTargetOf", () => {
  it("finds the Work organization the owner of a Personal organization owns", () => {
    expect(moveTargetOf([PERSONAL, ACME], PERSONAL)).toBe(ACME);
  });

  it("is null for an admin of the Work organization", () => {
    expect(
      moveTargetOf([PERSONAL, { ...ACME, myRole: "admin" }], PERSONAL),
    ).toBeNull();
  });

  it("is null when the organization on screen is not their own Personal one", () => {
    expect(moveTargetOf([PERSONAL, ACME], ACME)).toBeNull();
    expect(
      moveTargetOf([PERSONAL, ACME], { ...PERSONAL, kind: undefined }),
    ).toBeNull();
    expect(
      moveTargetOf([PERSONAL, ACME], { ...PERSONAL, myRole: "admin" }),
    ).toBeNull();
  });

  it("is null without a Work organization", () => {
    expect(moveTargetOf([PERSONAL], PERSONAL)).toBeNull();
    expect(
      moveTargetOf([PERSONAL, { ...ACME, kind: undefined }], PERSONAL),
    ).toBeNull();
  });
});

describe("moveViewOf", () => {
  it("offers Move back only before moveBackUntil", () => {
    expect(moveViewOf(DONE, 999, null)).toBe("done");
    expect(moveViewOf(DONE, 1_000, null)).toBe("default");
    expect(moveViewOf({ ...DONE, moveBackUntil: null }, 0, null)).toBe(
      "default",
    );
  });

  it("shows Moved back only right after Move back was clicked here", () => {
    const back: ProjectMove = { ...DONE, status: "moved_back" };
    expect(moveViewOf(back, 0, "move_1")).toBe("moved_back");
    expect(moveViewOf(back, 0, null)).toBe("default");
  });

  it("follows the server for the other states", () => {
    expect(moveViewOf(null, 0, null)).toBe("default");
    expect(moveViewOf({ ...DONE, status: "running" }, 0, null)).toBe("moving");
    expect(moveViewOf({ ...DONE, status: "moving_back" }, 0, null)).toBe(
      "moving_back",
    );
    expect(moveViewOf({ ...DONE, status: "failed" }, 0, null)).toBe("failed");
  });
});

describe("countsFor", () => {
  it("needs no answer for nothing ticked, and uses the first preview for all", () => {
    const previewFor = vi.fn(() => PREVIEW);
    expect(countsFor(PREVIEW, [], previewFor)).toMatchObject({
      collaborators: { members: 0, guests: 0, guestEmails: [] },
      remainingProjects: 2,
    });
    expect(countsFor(PREVIEW, ["p_visual", "p_excalidraw"], previewFor)).toBe(
      PREVIEW,
    );
    expect(previewFor).not.toHaveBeenCalled();
    countsFor(PREVIEW, ["p_visual"], previewFor);
    expect(previewFor).toHaveBeenCalledWith(["p_visual"]);
  });
});

describe("useProjectMoves", () => {
  it("skips both queries for a null target", () => {
    const { result } = renderHook(() =>
      useProjectMoves({
        fromOrganizationId: "org_sam",
        toOrganizationId: null,
      }),
    );
    expect(convex.calls.map((call) => call.args)).toEqual(["skip", "skip"]);
    expect(result.current.preview).toBeUndefined();
    expect(result.current.latest).toBeUndefined();
  });

  it("asks for every project and the latest move from the Personal organization", () => {
    convex.answers.set("projectMoves:preview", PREVIEW);
    convex.answers.set("projectMoves:latestForOrganization", null);
    const { result } = renderHook(() =>
      useProjectMoves({
        fromOrganizationId: "org_sam",
        toOrganizationId: "org_acme",
      }),
    );
    expect(convex.calls).toEqual([
      {
        name: "projectMoves:preview",
        args: { fromOrganizationId: "org_sam", toOrganizationId: "org_acme" },
      },
      {
        name: "projectMoves:latestForOrganization",
        args: { organizationId: "org_sam" },
      },
    ]);
    expect(result.current.preview).toBe(PREVIEW);
    expect(result.current.latest).toBeNull();
  });

  it("starts with only the ticked ids and moves back by id", async () => {
    const { result } = renderHook(() =>
      useProjectMoves({
        fromOrganizationId: "org_sam",
        toOrganizationId: "org_acme",
      }),
    );
    const start = convex.mutations.get("projectMoves:start")!;
    const moveBack = convex.mutations.get("projectMoves:moveBack")!;
    start.mockResolvedValue({ moveId: "move_1" });
    moveBack.mockResolvedValue({ ok: true });

    await expect(result.current.start(["p_visual"])).resolves.toBe("move_1");
    expect(start).toHaveBeenCalledWith({
      fromOrganizationId: "org_sam",
      toOrganizationId: "org_acme",
      projectIds: ["p_visual"],
    });
    await result.current.moveBack("move_1");
    expect(moveBack).toHaveBeenCalledWith({ moveId: "move_1" });
  });
});

describe("useMovePreviewFor", () => {
  const args = {
    fromOrganizationId: "org_sam",
    toOrganizationId: "org_acme",
    projectIds: ["p_visual"],
  };

  it("is skipped until enabled", () => {
    renderHook(() => useMovePreviewFor({ ...args, enabled: false }));
    expect(convex.calls.map((call) => call.args)).toEqual(["skip"]);
  });

  it("keeps the last answer while the next one loads", () => {
    const one = { ...PREVIEW, remainingProjects: 1 };
    convex.answers.set("projectMoves:preview", one);
    const { result, rerender } = renderHook(
      (projectIds: string[]) =>
        useMovePreviewFor({ ...args, projectIds, enabled: true }),
      { initialProps: ["p_visual"] },
    );
    expect(result.current).toBe(one);
    expect(convex.calls.at(-1)?.args).toEqual(args);

    convex.answers.delete("projectMoves:preview");
    rerender(["p_excalidraw"]);
    expect(result.current).toBe(one);
  });
});
