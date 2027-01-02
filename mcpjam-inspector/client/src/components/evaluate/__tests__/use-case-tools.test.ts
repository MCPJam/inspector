import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { EvalSuite } from "@/components/evals/types";
import { useCaseTools } from "../case-steps/use-case-tools";

const listEvalTools = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apis/evals-api", () => ({ listEvalTools }));

const suite = {
  _id: "suite-1",
  environment: { servers: ["Orders"] },
} as unknown as EvalSuite;

it("offers MCPJam's resource tools beside the server's, once those are known", async () => {
  listEvalTools.mockResolvedValue({ tools: [{ name: "get_order" }] });
  const { result } = renderHook(() => useCaseTools("project-1", suite));

  expect(result.current).toEqual([]);
  await waitFor(() =>
    expect(result.current.map((tool) => tool.name)).toEqual([
      "get_order",
      "list_mcp_resources",
      "list_mcp_resource_templates",
      "read_mcp_resource",
    ]),
  );
});
