import { useLayoutEffect } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { loadEventsCatalog } from "@/lib/apis/mcp-events-api";
import { useEventsCatalog } from "../use-events-catalog";

vi.mock("@/lib/apis/mcp-events-api", () => ({ loadEventsCatalog: vi.fn() }));

it("never commits the previous server's capabilities under the new name", async () => {
  const first = {
    events: [],
    support: { handshakeObserved: true, declared: false, listChanged: false },
  };
  const second = { ...first, support: { ...first.support, declared: true } };
  vi.mocked(loadEventsCatalog)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second);

  const commits: boolean[] = [];
  const { result, rerender } = renderHook(
    (serverName: string) => {
      const { catalog } = useEventsCatalog({
        serverName,
        hasServer: true,
        connected: true,
      });
      // Capture even the first commit, before the fetch effect starts.
      useLayoutEffect(() => {
        if (serverName === "second" && catalog) {
          commits.push(catalog.support.declared);
        }
      });
      return catalog;
    },
    { initialProps: "first" },
  );

  await waitFor(() => expect(result.current).toBe(first));
  rerender("second");
  await waitFor(() => expect(result.current).toBe(second));
  expect(commits).not.toContain(false);
});
