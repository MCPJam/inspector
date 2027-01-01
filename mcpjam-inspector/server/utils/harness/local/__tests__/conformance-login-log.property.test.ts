import { checkProperty } from "@mcpjam/testing/property";
import { expect, it, vi } from "vitest";
import { checkLoginLog } from "../conformance/login-log.js";

vi.mock("node:timers/promises", () => ({ setTimeout: async () => undefined }));

it("requires a rejection within the platform's read window and no browser attempt", async () => {
  const report = await checkProperty(
    async (draw) => {
      const platform = draw.pick(["win32", "linux", "darwin"] as const);
      const arrival = draw.choice(4);
      const browserAt = draw.choice(4);
      const lines: string[] = [];
      let reads = 0;
      const failures = await checkLoginLog(
        async () => {
          const index = reads++;
          const logs = ["private-credential"];
          if (index === arrival) logs.push("login check result: false");
          if (index === browserAt) logs.push("Waiting for login result");
          return logs;
        },
        platform,
        (line) => lines.push(line),
      );
      const expected = platform === "win32" ? Math.min(arrival + 1, 4) : 1;
      if (reads !== expected) return "unexpected number of log reads";
      const opened = browserAt < expected;
      if (failures.some((f) => f.includes("browser")) !== opened)
        return "a browser attempt must fail even if a later log omits it";
      if (failures.length !== Number(arrival >= expected) + Number(opened))
        return "the verdict did not match the observed login evidence";
      if (lines.join("").includes("private-credential")) return "leaked a log";
      if (platform !== "win32" && lines.length) return "unexpected diagnostics";
      if (platform === "win32") {
        draw.saw(arrival === 0 ? "first" : arrival < 4 ? "late" : "absent");
        if (
          lines.length !== reads ||
          lines.findIndex((line) => line.includes("rejected=true")) !==
            (arrival < 4 ? arrival : -1)
        )
          return "missing or misreported login observation";
      }
    },
    { everyCase: true, maxCases: 100 },
  );
  expect(report.saw).toEqual({ first: 5, late: 15, absent: 5 });
});

it("distinguishes missing, empty, and unreadable logs without printing paths", async () => {
  const lines: string[] = [];
  const failures = await checkLoginLog(
    async () => {
      if (!lines.length) return [];
      if (lines.length === 1) return [""];
      throw new Error("private-path");
    },
    "win32",
    (line) => lines.push(line),
  );
  expect(lines[0]).toContain("files=0 bytes=0");
  expect(lines[1]).toContain("files=1 bytes=0");
  expect(lines[2]).toContain("readError=true");
  expect(failures).toContain("could not read the CLI login logs");
  expect(JSON.stringify({ lines, failures })).not.toContain("private-path");
});
