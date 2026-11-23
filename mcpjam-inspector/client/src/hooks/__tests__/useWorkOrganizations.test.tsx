import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import type { Organization } from "@/hooks/useOrganizations";
import type {
  OrganizationAccessRequestRow,
  SignupCompanyAnswer,
} from "../useWorkOrganizations";

const convex = vi.hoisted(() => ({
  answer: undefined as SignupCompanyAnswer | Error | undefined,
  requests: undefined as OrganizationAccessRequestRow[] | Error | undefined,
  stepRequests: [] as unknown[],
  listArgs: [] as unknown[],
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));

vi.mock("convex/react", async () => {
  const { getFunctionName: nameOf } = await import("convex/server");
  return {
    // Soft reads: a skipped one sends no request at all.
    useQueries: (queries: Record<string, { query: never; args: unknown }>) =>
      Object.fromEntries(
        Object.entries(queries).map(([key, { query, args }]) => {
          const name = nameOf(query);
          if (name === "projectAccessRequests:listForOrganization") {
            convex.listArgs.push(args);
            return [key, convex.requests];
          }
          if (name !== "workOrganizations:getSignupCompanyStep") {
            return [key, undefined];
          }
          convex.stepRequests.push(args);
          return [key, convex.answer];
        }),
      ),
    useMutation: (ref: never) => {
      const name = nameOf(ref);
      if (!convex.mutations.has(name)) convex.mutations.set(name, vi.fn());
      return convex.mutations.get(name);
    },
  };
});

const organizations = vi.hoisted(() => ({ list: [] as Organization[] }));
vi.mock("@/hooks/useOrganizations", () => ({
  useOrganizationQueries: () => ({ sortedOrganizations: organizations.list }),
}));

const navigateApp = vi.hoisted(() => vi.fn());
vi.mock("@/lib/app-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-navigation")>()),
  navigateApp,
}));

import {
  completeCompanyStepRef,
  personalOrganizationOf,
  resolveSignupCompanyRef,
  shownStepOf,
  useOrganizationJoinRequests,
  useSignupCompanyStep,
} from "../useWorkOrganizations";

const JOIN: SignupCompanyAnswer = {
  step: "join",
  organizationId: "org_acme",
  name: "Acme",
  domain: "acme.com",
};

function mutation(ref: Parameters<typeof getFunctionName>[0]) {
  const name = getFunctionName(ref);
  if (!convex.mutations.has(name)) convex.mutations.set(name, vi.fn());
  return convex.mutations.get(name)!;
}

function org(overrides: Partial<Organization>): Organization {
  return {
    _id: "org_other",
    name: "Other",
    createdBy: "user_jo",
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderGate(initial: { eligible: boolean; roleGateShown: boolean }) {
  return renderHook((props) => useSignupCompanyStep(props), {
    initialProps: initial,
  });
}

const SHOWN_JOIN = { ...JOIN, joinWithoutApproval: false };

describe("shownStepOf", () => {
  it("shows join and owner answers that carry an organization, name and domain", () => {
    expect(shownStepOf(JOIN)).toEqual(SHOWN_JOIN);
    expect(shownStepOf({ ...JOIN, step: "owner" })?.step).toBe("owner");
  });

  it("carries joinWithoutApproval only when the server says true", () => {
    expect(shownStepOf({ ...JOIN, joinWithoutApproval: true })).toEqual({
      ...JOIN,
      joinWithoutApproval: true,
    });
    expect(
      shownStepOf({ ...JOIN, joinWithoutApproval: false })?.joinWithoutApproval,
    ).toBe(false);
  });

  it("shows nothing for none, a missing field, or a request already made", () => {
    // `none` is also the answer for a hidden Work organization and a public domain.
    expect(shownStepOf({ step: "none" })).toBeNull();
    expect(shownStepOf(undefined)).toBeNull();
    expect(shownStepOf({ ...JOIN, domain: undefined })).toBeNull();
    expect(shownStepOf({ ...JOIN, name: "" })).toBeNull();
    expect(shownStepOf({ ...JOIN, requestStatus: "declined" })).toBeNull();
    expect(shownStepOf({ ...JOIN, requestStatus: "pending" })).toBeNull();
  });
});

describe("personalOrganizationOf", () => {
  const nameOf = (organizations: Organization[]) =>
    personalOrganizationOf(organizations, "org_acme")?.name ?? null;

  it("prefers their own Personal kind, then one they created with no kind", () => {
    expect(
      nameOf([
        org({ _id: "org_acme", name: "Acme", isCreator: true, kind: "work" }),
        org({
          _id: "org_jo",
          name: "Jo's Org",
          kind: "personal",
          isCreator: true,
        }),
      ]),
    ).toBe("Jo's Org");
    expect(
      nameOf([
        org({ _id: "org_acme", name: "Acme", isCreator: true }),
        org({ _id: "org_alex", name: "Alex's Org", isCreator: true }),
      ]),
    ).toBe("Alex's Org");
    expect(
      nameOf([org({ _id: "org_acme", name: "Acme", isCreator: true })]),
    ).toBeNull();
  });

  it("never picks a collaborator's Personal organization or another Work one", () => {
    expect(
      nameOf([
        // Sorted first because it was updated last.
        org({ _id: "org_sam", name: "Sam's Org", kind: "personal" }),
        org({ _id: "org_beta", name: "Beta", kind: "work", isCreator: true }),
        org({
          _id: "org_jo",
          name: "Jo's Org",
          kind: "personal",
          isCreator: true,
        }),
      ]),
    ).toBe("Jo's Org");
    expect(
      nameOf([
        org({ _id: "org_beta", name: "Beta", kind: "work", isCreator: true }),
        org({ _id: "org_legacy", name: "Jo's Org", isCreator: true }),
      ]),
    ).toBe("Jo's Org");
  });
});

describe("useSignupCompanyStep", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    convex.answer = undefined;
    convex.stepRequests = [];
    convex.mutations.clear();
    navigateApp.mockClear();
    organizations.list = [
      org({
        _id: "org_jo",
        name: "Jo's Org",
        kind: "personal",
        isCreator: true,
      }),
    ];
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => consoleError.mockRestore());

  it("skips the step query for anyone outside the role question's population", () => {
    const { result } = renderGate({ eligible: false, roleGateShown: false });
    expect(result.current.gate).toEqual({ kind: "hidden" });
    expect(convex.stepRequests).toEqual([]);
    expect(mutation(resolveSignupCompanyRef)).not.toHaveBeenCalled();
  });

  it("skips the step query while the role question is unanswered", () => {
    const { result } = renderGate({ eligible: true, roleGateShown: true });
    expect(result.current.gate).toEqual({ kind: "hidden" });
    expect(convex.stepRequests).toEqual([]);
  });

  it("resolves once after the role saves and stays busy until the query answers", async () => {
    const resolve = deferred<SignupCompanyAnswer>();
    mutation(resolveSignupCompanyRef).mockReturnValue(resolve.promise);
    const { result, rerender } = renderGate({
      eligible: true,
      roleGateShown: true,
    });

    act(() => result.current.onRoleSaved());
    rerender({ eligible: true, roleGateShown: false });
    expect(result.current.gate).toEqual({ kind: "resolving" });
    expect(mutation(resolveSignupCompanyRef)).toHaveBeenCalledTimes(1);
    expect(mutation(resolveSignupCompanyRef)).toHaveBeenCalledWith({});

    await act(async () => resolve.resolve(JOIN));
    // Settled, but the query has not answered yet.
    expect(result.current.gate).toEqual({ kind: "resolving" });

    convex.answer = JOIN;
    rerender({ eligible: true, roleGateShown: false });
    expect(result.current.gate).toMatchObject({
      kind: "show",
      step: SHOWN_JOIN,
      personalOrganizationName: "Jo's Org",
      personalOrganizationId: "org_jo",
    });
    act(() => result.current.onRoleSaved());
    rerender({ eligible: true, roleGateShown: false });
    expect(mutation(resolveSignupCompanyRef)).toHaveBeenCalledTimes(1);
  });

  it("never resolves when the role was not saved in this session", () => {
    convex.answer = { ...JOIN, step: "owner" };
    const { result } = renderGate({ eligible: true, roleGateShown: false });
    expect(mutation(resolveSignupCompanyRef)).not.toHaveBeenCalled();
    expect(result.current.gate).toMatchObject({
      kind: "show",
      step: { step: "owner" },
    });
  });

  it("falls through to the app when resolving fails", async () => {
    mutation(resolveSignupCompanyRef).mockRejectedValue(new Error("down"));
    convex.answer = JOIN;
    const { result, rerender } = renderGate({
      eligible: true,
      roleGateShown: true,
    });
    await act(async () => {
      result.current.onRoleSaved();
      rerender({ eligible: true, roleGateShown: false });
    });
    expect(result.current.gate).toEqual({ kind: "hidden" });
    expect(consoleError).toHaveBeenCalledWith(
      "[signup] Failed to resolve the company step",
      expect.any(Error),
    );
  });

  it("stops waiting when the step query fails", async () => {
    mutation(resolveSignupCompanyRef).mockResolvedValue(JOIN);
    convex.answer = new Error("query failed");
    const { result, rerender } = renderGate({
      eligible: true,
      roleGateShown: true,
    });
    await act(async () => {
      result.current.onRoleSaved();
      rerender({ eligible: true, roleGateShown: false });
    });
    expect(result.current.gate).toEqual({ kind: "hidden" });
  });

  it("keeps a shown step until it is finished, whatever the server answers", async () => {
    convex.answer = JOIN;
    const { result, rerender } = renderGate({
      eligible: true,
      roleGateShown: false,
    });
    expect(result.current.gate.kind).toBe("show");

    convex.answer = { step: "none" };
    rerender({ eligible: true, roleGateShown: false });
    expect(result.current.gate).toMatchObject({
      kind: "show",
      step: SHOWN_JOIN,
    });

    act(() => {
      if (result.current.gate.kind === "show") result.current.gate.finish();
    });
    expect(result.current.gate).toEqual({ kind: "hidden" });
    expect(navigateApp).not.toHaveBeenCalled();
  });

  it("leaves to the Work organization after Set up or Join", () => {
    convex.answer = { ...JOIN, step: "owner" };
    const { result } = renderGate({ eligible: true, roleGateShown: false });
    act(() => {
      if (result.current.gate.kind === "show")
        result.current.gate.finish("work");
    });
    expect(result.current.gate).toEqual({ kind: "hidden" });
    expect(navigateApp).toHaveBeenCalledWith("/organizations/org_acme");
  });

  it("leaves to the Personal organization's move review after Move", () => {
    convex.answer = { ...JOIN, step: "owner" };
    const { result } = renderGate({ eligible: true, roleGateShown: false });
    act(() => {
      if (result.current.gate.kind === "show")
        result.current.gate.finish("move");
    });
    expect(navigateApp).toHaveBeenCalledWith(
      "/organizations/org_jo?move=review",
    );
  });

  it("stays where it is after Move when the Personal organization is unknown", () => {
    organizations.list = [];
    convex.answer = { ...JOIN, step: "owner" };
    const { result } = renderGate({ eligible: true, roleGateShown: false });
    expect(result.current.gate).toMatchObject({ personalOrganizationId: null });
    act(() => {
      if (result.current.gate.kind === "show")
        result.current.gate.finish("move");
    });
    expect(result.current.gate).toEqual({ kind: "hidden" });
    expect(navigateApp).not.toHaveBeenCalled();
  });

  it("asks with one completeCompanyStep call and continues with another", async () => {
    convex.answer = JOIN;
    const complete = mutation(completeCompanyStepRef);
    complete.mockResolvedValue({ ok: true });
    const { result } = renderGate({ eligible: true, roleGateShown: false });
    if (result.current.gate.kind !== "show") throw new Error("step not shown");

    expect(await result.current.gate.actions.ask()).toBe(true);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith({ choice: "ask" });
    expect([...convex.mutations.keys()]).not.toContain(
      "projectAccessRequests:requestOrganizationAccess",
    );

    // Another tab closed the step with Continue: no request stands.
    complete.mockResolvedValueOnce({ ok: true, requested: false });
    expect(await result.current.gate.actions.ask()).toBe(false);
    complete.mockResolvedValueOnce({ ok: true, requested: true });
    expect(await result.current.gate.actions.ask()).toBe(true);

    await result.current.gate.actions.continue();
    expect(complete).toHaveBeenLastCalledWith({ choice: "continue" });

    complete.mockRejectedValueOnce(new Error("down"));
    await expect(result.current.gate.actions.ask()).rejects.toThrow("down");
  });

  it("sends join, setup and move as completeCompanyStep choices", async () => {
    convex.answer = { ...JOIN, step: "owner" };
    const complete = mutation(completeCompanyStepRef);
    complete.mockResolvedValue({ ok: true });
    const { result } = renderGate({ eligible: true, roleGateShown: false });
    if (result.current.gate.kind !== "show") throw new Error("step not shown");

    for (const choice of ["join", "setup", "move"] as const) {
      await result.current.gate.actions[choice]();
      expect(complete).toHaveBeenLastCalledWith({ choice });
    }
    expect(complete).toHaveBeenCalledTimes(3);
  });
});

describe("useOrganizationJoinRequests", () => {
  beforeEach(() => {
    convex.listArgs = [];
    convex.requests = undefined;
    convex.mutations.clear();
  });

  it("skips the query for members and guests", () => {
    convex.requests = [];
    const { result } = renderHook(() =>
      useOrganizationJoinRequests({
        organizationId: "org_acme",
        enabled: false,
      }),
    );
    expect(convex.listArgs).toEqual([]);
    expect(result.current.requests).toEqual([]);
  });

  it("shows no requests when the read fails, as before the backend ships", () => {
    convex.requests = new Error(
      "Could not find public function for 'projectAccessRequests:listForOrganization'",
    );
    const { result } = renderHook(() =>
      useOrganizationJoinRequests({
        organizationId: "org_acme",
        enabled: true,
      }),
    );
    expect(convex.listArgs).toContainEqual({ organizationId: "org_acme" });
    expect(result.current.requests).toEqual([]);
  });

  it("lists join requests only, and nothing while loading", () => {
    const { result, rerender } = renderHook(() =>
      useOrganizationJoinRequests({
        organizationId: "org_acme",
        enabled: true,
      }),
    );
    expect(result.current.requests).toEqual([]);
    expect(convex.listArgs).toContainEqual({ organizationId: "org_acme" });

    const join = {
      requestId: "req_jo",
      userId: "user_jo",
      name: "Jo Chen",
      email: "jo@acme.com",
      requestedAt: 1,
    };
    convex.requests = [join, { ...join, requestId: "req_p", projectId: "p_1" }];
    rerender();
    expect(result.current.requests).toEqual([join]);
  });

  it("decides through BA-8's mutation", async () => {
    const { result } = renderHook(() =>
      useOrganizationJoinRequests({
        organizationId: "org_acme",
        enabled: true,
      }),
    );
    const decide = convex.mutations.get(
      "projectAccessRequests:decideProjectAccessRequest",
    )!;
    decide.mockResolvedValue({ status: "declined", access: "pending" });
    await result.current.decide("req_jo", "decline");
    expect(decide).toHaveBeenCalledWith({
      requestId: "req_jo",
      decision: "decline",
    });
  });
});
