import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Organization } from "@/hooks/useOrganizations";
import type { WorkHomeCards } from "../useWorkHome";

const convex = vi.hoisted(() => ({
  answer: undefined as WorkHomeCards | Error | undefined,
  cardRequests: [] as unknown[],
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));

vi.mock("convex/react", async () => {
  const { getFunctionName: nameOf } = await import("convex/server");
  const mutation = (name: string) => {
    if (!convex.mutations.has(name)) convex.mutations.set(name, vi.fn());
    return convex.mutations.get(name);
  };
  return {
    // A skipped soft read sends no request at all.
    useQueries: (queries: Record<string, { query: never; args: unknown }>) =>
      Object.fromEntries(
        Object.entries(queries).map(([key, { query, args }]) => {
          if (nameOf(query) !== "workHome:getCards") return [key, undefined];
          convex.cardRequests.push(args);
          return [key, convex.answer];
        }),
      ),
    useMutation: (ref: never) => mutation(nameOf(ref)),
  };
});

const organizations = vi.hoisted(() => ({ list: [] as Organization[] }));
vi.mock("@/hooks/useOrganizations", () => ({
  useOrganizationQueries: () => ({ sortedOrganizations: organizations.list }),
}));

import { useWorkHome } from "../useWorkHome";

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

function mutation(name: string) {
  if (!convex.mutations.has(name)) convex.mutations.set(name, vi.fn());
  return convex.mutations.get(name)!;
}

const COMPANY_CARDS: WorkHomeCards = {
  company: {
    organizationId: "org_acme",
    name: "Acme",
    domain: "acme.com",
    joinWithoutApproval: false,
    state: "ask",
  },
};

describe("useWorkHome", () => {
  beforeEach(() => {
    convex.answer = undefined;
    convex.cardRequests = [];
    convex.mutations.clear();
    organizations.list = [
      org({
        _id: "org_jo",
        name: "Jo's Org",
        kind: "personal",
        isCreator: true,
      }),
      org({ _id: "org_acme", name: "Acme", kind: "work" }),
    ];
  });

  it("skips the query without an organization", () => {
    convex.answer = COMPANY_CARDS;
    const { result } = renderHook(() => useWorkHome(null));
    expect(convex.cardRequests).toEqual([]);
    expect(result.current.cards).toBeNull();
    expect(result.current.viewedOrganizationName).toBeNull();
  });

  it("has no cards while loading or after an error", () => {
    const { result, rerender } = renderHook(() => useWorkHome("org_jo"));
    expect(result.current.cards).toBeNull();
    convex.answer = new Error("getCards failed");
    rerender();
    expect(result.current.cards).toBeNull();
    expect(convex.cardRequests).toContainEqual({ organizationId: "org_jo" });
  });

  it("returns the server's cards with the organization names", () => {
    convex.answer = COMPANY_CARDS;
    const { result } = renderHook(() => useWorkHome("org_jo"));
    expect(result.current.cards).toEqual(COMPANY_CARDS);
    expect(result.current.viewedOrganizationName).toBe("Jo's Org");
    expect(result.current.personalOrganizationName).toBe("Jo's Org");
  });

  it("calls each backend function with its arguments", async () => {
    mutation("workOrganizations:joinNow").mockResolvedValue({
      status: "seat_pending",
    });
    const { result } = renderHook(() => useWorkHome("org_jo"));
    const { actions } = result.current;

    await actions.ask("org_acme");
    expect(
      mutation("projectAccessRequests:requestOrganizationAccess"),
    ).toHaveBeenCalledWith({ organizationId: "org_acme" });
    await expect(actions.join("org_acme")).resolves.toBe("seat_pending");
    expect(mutation("workOrganizations:joinNow")).toHaveBeenCalledWith({
      organizationId: "org_acme",
    });
    await actions.setUp();
    await actions.move();
    expect(
      mutation("workOrganizations:completeCompanyStep").mock.calls,
    ).toEqual([[{ choice: "setup" }], [{ choice: "move" }]]);
    await actions.dismiss("org_acme", "declined");
    expect(mutation("workHome:dismiss")).toHaveBeenCalledWith({
      organizationId: "org_acme",
      card: "declined",
    });
  });

  it("rejects when the server refuses a call", async () => {
    mutation("workHome:dismiss").mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => useWorkHome("org_acme"));
    await expect(
      result.current.actions.dismiss("org_acme", "joined"),
    ).rejects.toThrow("offline");
  });
});
