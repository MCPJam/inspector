import { expect, it } from "vitest";
import {
  compareWebBuild,
  repeatWebSuite,
  type WebBuild,
  type QualificationTrial,
  type SelectionTrial,
} from "../web-build-comparison";
import { webTurnMessages } from "../web-client-trace";

const build: WebBuild = {
  client: "web",
  version: "1",
  os: "test",
  route: "browser",
  venue: "local",
  accountClass: "standard",
  workspacePolicy: "allowed",
  harnessRevision: "driver",
  serverRevision: "echo",
};
function trial(marker: string): QualificationTrial {
  const answer = "echo said: private-" + marker;
  const args = { message: marker };
  const messages = webTurnMessages(
    { conversationId: marker, url: "", replyText: answer, toolCalls: [] },
    [
      {
        match: "wire-only",
        ledgerEntryId: marker,
        toolName: "echo",
        state: "result",
        input: args,
      },
    ],
    marker,
  );
  return {
    kind: "qualification",
    build,
    attemptId: marker,
    assisted: false,
    chatId: marker,
    freshChat: true,
    driverInstance: marker,
    restoredOnFreshRunner: false,
    setupVerified: true,
    resetVerified: true,
    evidenceRef: "obs-" + marker,
    echo: {
      answer,
      marker,
      messages,
      upstream: [{ name: "echo", arguments: args, reply: "private-" + marker }],
    },
  };
}
it("asks for a driver restart and three independent chats", async () => {
  const requests: boolean[] = [];
  const report = await repeatWebSuite(
    build,
    async ({ marker, restartDriver }) => {
      requests.push(restartDriver);
      return trial(marker);
    },
  );
  expect(requests).toEqual([false, true, false]);
  expect(report.enabled).toBe(true);
  expect(JSON.stringify(report)).not.toContain("private-");
});
it("requires three consecutive passes on that build and route", () => {
  const runs = ["a", "b", "c"].map(trial);
  for (const attempts of [
    runs.slice(1),
    runs.map((t) => ({ ...t, assisted: true })),
    runs.map((t) => ({ ...t, driverInstance: "same" })),
    runs.map((t) => ({ ...t, chatId: "same" })),
    [...runs, { ...trial("d"), resetVerified: false }],
    [...runs, { ...trial("d"), echo: { ...trial("d").echo, upstream: null } }],
  ])
    expect(compareWebBuild(build, attempts).enabled).toBe(false);
  expect(compareWebBuild({ ...build, version: "2" }, runs).enabled).toBe(false);
  const hosted: WebBuild = { ...build, venue: "hosted" };
  expect(
    compareWebBuild(
      hosted,
      runs.map((t) => ({ ...t, build: hosted })),
    ).enabled,
  ).toBe(false);
  expect(
    compareWebBuild(
      hosted,
      runs.map((t) => ({ ...t, build: hosted, restoredOnFreshRunner: true })),
    ).enabled,
  ).toBe(true);
  expect(() => compareWebBuild(build, [...runs, ...runs])).toThrow(/unique/);
});
it("stops on uncertain evidence and never calls an unknown build", async () => {
  let attempts = 0;
  const run = async ({ marker }: { marker: string }) => {
    attempts++;
    const t = trial(marker);
    return { ...t, echo: { ...t.echo, upstream: null } };
  };
  expect(
    (await repeatWebSuite({ ...build, version: "unknown" }, run)).enabled,
  ).toBe(false);
  expect((await repeatWebSuite(build, run)).enabled).toBe(false);
  expect(attempts).toBe(1);
});
it("counts trials, not calls, apart from controls, exclusions and assisted choices", () => {
  const t = trial("sample");
  const choice: SelectionTrial = {
    kind: "selection",
    attemptId: "one",
    build,
    assisted: false,
    evidenceRef: "1",
    eligible: true,
    completed: true,
    fullyObserved: true,
    forced: false,
    messages: [...t.echo.messages, ...trial("second").echo.messages],
    targetTool: "echo",
    taskPassed: true,
    latencyMs: 22,
    costUsd: 0.25,
  };
  const result = compareWebBuild(build, [
    {
      kind: "control",
      attemptId: "control",
      fixtureRevision: "1",
      driverRevision: "2",
      graderRevision: "3",
      echo: t.echo,
    },
    choice,
    {
      ...choice,
      attemptId: "zero",
      messages: [{ role: "assistant", content: "nothing" }],
      taskPassed: false,
      latencyMs: 12,
    },
    { ...choice, attemptId: "forced", forced: true },
    { ...choice, attemptId: "assisted", assisted: true, costUsd: null },
    { ...choice, attemptId: "missing", messages: null },
    { ...choice, attemptId: "partial", fullyObserved: false },
    { ...choice, attemptId: "ineligible", eligible: false },
    { ...choice, attemptId: "unfinished", completed: false },
  ]);
  expect(result.controls).toMatchObject([{ verdict: "pass" }]);
  expect(result.enabled).toBe(false);
  expect(result.groups).toMatchObject([
    {
      assisted: false,
      selection: {
        numerator: 1,
        denominator: 2,
        taskSuccess: 1,
        meanLatencyMs: 17,
        costUsd: 0.5,
        exclusions: { forced: 1, unobserved: 2, ineligible: 1, unfinished: 1 },
      },
    },
    {
      assisted: true,
      selection: { numerator: 1, denominator: 1, costUsd: null },
    },
  ]);
});
