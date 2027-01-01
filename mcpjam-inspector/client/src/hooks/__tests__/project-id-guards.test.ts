import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  useQueryCalls: [] as Array<{ name: unknown; args: unknown }>,
  useSoftQueryCalls: [] as Array<{ name: string; args: unknown }>,
}));

vi.mock("convex/react", () => ({
  useQuery: (name: unknown, args: unknown) => {
    state.useQueryCalls.push({ name, args });
    return undefined;
  },
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
}));

vi.mock("@/hooks/use-soft-query", () => ({
  useSoftQuery: (name: string, args: unknown) => {
    state.useSoftQueryCalls.push({ name, args });
    return { data: undefined, error: null };
  },
}));

import { useEventsAccess } from "../use-events-access";
import { useComputerStatus } from "../useProjectComputer";

const NON_CONVEX_IDS = [
  "none",
  "null",
  "undefined",
  "local_abc",
  "project_abc",
  "550e8400-e29b-41d4-a716-446655440000",
  "",
  "  ",
  null,
] as const;

beforeEach(() => {
  state.useQueryCalls = [];
  state.useSoftQueryCalls = [];
});

describe("useEventsAccess — projectId guard", () => {
  it.each([...NON_CONVEX_IDS, undefined])(
    "skips eventSubscriptions:access for non-Convex id %j",
    (projectId) => {
      renderHook(() => useEventsAccess(projectId));
      expect(state.useSoftQueryCalls).toEqual([
        { name: "eventSubscriptions:access", args: "skip" },
      ]);
    },
  );

  it("queries eventSubscriptions:access for a real Convex project id", () => {
    renderHook(() => useEventsAccess("v97cz533abc"));
    expect(state.useSoftQueryCalls).toEqual([
      {
        name: "eventSubscriptions:access",
        args: { projectId: "v97cz533abc" },
      },
    ]);
  });
});

describe("useComputerStatus — projectId guard", () => {
  it.each(NON_CONVEX_IDS)(
    "skips projectComputers:getComputerStatus for non-Convex id %j",
    (projectId) => {
      renderHook(() => useComputerStatus(projectId));
      expect(state.useQueryCalls).toEqual([
        { name: "projectComputers:getComputerStatus", args: "skip" },
      ]);
    },
  );

  it("queries projectComputers:getComputerStatus for a real Convex project id", () => {
    renderHook(() => useComputerStatus("v97cz533abc"));
    expect(state.useQueryCalls).toEqual([
      {
        name: "projectComputers:getComputerStatus",
        args: { projectId: "v97cz533abc" },
      },
    ]);
  });
});
