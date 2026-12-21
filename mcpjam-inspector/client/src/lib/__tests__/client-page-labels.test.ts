import { describe, expect, it } from "vitest";
import {
  clientPageComparisonNote,
  clientPageLabels,
  runClientPage,
  runClientPages,
  type RunClientPage,
} from "../client-page-labels";

describe("runClientPages", () => {
  it("reads each held record by run id, and skips runs not held", () => {
    const pages = runClientPages([
      { _id: "on-page", runnerCapabilities: ["client-page:1"] },
      { _id: "today", runnerCapabilities: ["harness-execution"] },
      { _id: "older" },
      null,
      undefined,
    ]);
    expect([...pages]).toEqual([
      ["on-page", "1"],
      ["today", null],
      ["older", null],
    ]);
    expect(runClientPage({})).toBeNull();
  });
});

describe("clientPageLabels", () => {
  const labels = (pages: RunClientPage[]) =>
    clientPageLabels(
      pages.map((page, index) => ({ id: `run-${index}`, page })),
      (run) => run.page,
      (covered) => covered.map((run) => run.id).join(", "),
    );

  it("names the version every run used", () => {
    expect(labels(["1"])).toEqual(["Client page v1"]);
    expect(labels(["1", "1"])).toEqual(["Client page v1"]);
  });

  it("adds nothing for runs with no record", () => {
    expect(labels([null])).toEqual([]);
    expect(labels([null, null])).toEqual([]);
    expect(labels([])).toEqual([]);
  });

  it("says which runs used a page when not all of them did", () => {
    expect(labels(["1", null])).toEqual(["Client page v1 on run-0"]);
    expect(labels(["1", "2", "1"])).toEqual([
      "Client page v1 on run-0, run-2",
      "Client page v2 on run-1",
    ]);
  });
});

describe("clientPageComparisonNote", () => {
  const base = (pages: RunClientPage[]) => ({ name: "the base run", pages });
  const compared = (pages: RunClientPage[]) => ({
    name: "the compared run",
    pages,
  });

  it("names both pages when one side used the client page and the other today's", () => {
    expect(clientPageComparisonNote(base([null]), compared(["1"]))).toBe(
      "The base run used the original page and the compared run used client page v1. Some of these changes can come from the page.",
    );
    expect(clientPageComparisonNote(base(["1"]), compared([null]))).toBe(
      "The base run used client page v1 and the compared run used the original page. Some of these changes can come from the page.",
    );
  });

  it("names both versions when the runs used different client pages", () => {
    expect(
      clientPageComparisonNote(
        { name: "Run #11", pages: ["1"] },
        { name: "this run", pages: ["2"] },
      ),
    ).toBe(
      "Run #11 used client page v1 and this run used client page v2. Some of these changes can come from the page.",
    );
  });

  it("says nothing when both sides used the same page", () => {
    expect(clientPageComparisonNote(base(["1"]), compared(["1"]))).toBeNull();
    expect(clientPageComparisonNote(base([null]), compared([null]))).toBeNull();
    expect(
      clientPageComparisonNote(base(["1", null]), compared([null, "1"])),
    ).toBeNull();
  });

  it("says a side used more than one page when its runs differ", () => {
    expect(
      clientPageComparisonNote(
        { name: "Run #11", pages: [null, null] },
        { name: "this run", pages: ["1", null] },
      ),
    ).toBe(
      "Run #11 used the original page and this run used more than one page. Some of these changes can come from the page.",
    );
  });

  it("says nothing without runs on both sides", () => {
    expect(clientPageComparisonNote(base([]), compared(["1"]))).toBeNull();
  });
});
