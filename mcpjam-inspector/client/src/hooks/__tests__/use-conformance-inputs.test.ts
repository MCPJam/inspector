import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  mergeConformanceInputs,
  useConformanceInputs,
} from "../use-conformance-inputs";
import { probesAfterRun } from "../use-conformance-probes";
import type { ConformanceProbes } from "../use-conformance-probes";

it("keeps merged inputs stable and retains local Tasks choices while the server has none saved", () => {
  const local: ConformanceProbes = {
    logProbe: { toolName: "draft-log" },
    tasksOverrides: { "tasks-inline-result": { toolName: "custom" } },
    logLevelOverride: { toolName: "loud", level: "error" },
  };
  const localFor = () => local;
  const { result, rerender } = renderHook(
    ({ shared }: { shared?: Record<string, ConformanceProbes> }) =>
      useConformanceInputs(shared, localFor),
    { initialProps: {} },
  );
  expect(result.current("alpha")).toBe(local);
  rerender({ shared: { alpha: { logProbe: { toolName: "saved-log" } } } });
  const merged = result.current("alpha");
  expect(merged).toEqual({ ...local, logProbe: { toolName: "saved-log" } });
  expect(result.current("alpha")).toBe(merged);
  rerender({ shared: {} });
  expect(result.current("constructor")).toBe(local);
});

it("keeps this browser's Not set for the log level advice until the server has one saved", () => {
  const logProbe = { toolName: "log" };
  expect(
    mergeConformanceInputs({ logProbe }, { logLevelOverride: null }),
  ).toEqual({ logProbe, logLevelOverride: null });
  // A saved value wins, a saved Not set included.
  expect(
    mergeConformanceInputs(
      { logLevelOverride: { toolName: "loud" } },
      { logLevelOverride: null },
    ),
  ).toEqual({ logLevelOverride: { toolName: "loud" } });
  expect(
    mergeConformanceInputs(
      { logLevelOverride: null },
      { logLevelOverride: { toolName: "loud" } },
    ),
  ).toEqual({ logLevelOverride: null });
});

it("uses shared S005 defaults over local run snapshots, including clearing", () => {
  const logProbe = { toolName: "hello-log" };
  const localCapabilityProbe = { toolName: "old-hello-tool" };
  const sharedCapabilityProbe = { toolName: "hello-typed" };
  const saved = probesAfterRun(
    { logProbe },
    { logProbe, loggingCapabilityProbe: localCapabilityProbe },
    {
      protocol: [
        "logging-capability-declared",
        "modern-logs-require-log-level",
      ],
    },
    "2026-07-28",
  );

  expect(saved.loggingCapabilityProbe).toEqual(localCapabilityProbe);
  expect(
    mergeConformanceInputs(
      { logProbe, loggingCapabilityProbe: sharedCapabilityProbe },
      saved,
    ),
  ).toEqual({ logProbe, loggingCapabilityProbe: sharedCapabilityProbe });
  expect(mergeConformanceInputs({ logProbe }, saved)).toEqual({ logProbe });

  const localFor = () => saved;
  const { result, rerender } = renderHook(
    ({ shared }: { shared?: Record<string, ConformanceProbes> }) =>
      useConformanceInputs(shared, localFor),
    { initialProps: {} },
  );
  expect(result.current("alpha")).toBe(saved);
  rerender({
    shared: {
      alpha: { logProbe, loggingCapabilityProbe: sharedCapabilityProbe },
    },
  });
  expect(result.current("alpha")).toEqual({
    logProbe,
    loggingCapabilityProbe: sharedCapabilityProbe,
  });
  rerender({ shared: { alpha: { logProbe } } });
  expect(result.current("alpha")).toEqual({ logProbe });
  rerender({ shared: {} });
  expect(result.current("alpha")).toBe(saved);
});

it("uses the saved S494 tool over a local draft, including clearing", () => {
  const logProbe = { toolName: "hello-log" };
  const local = { logProbe, streamNotificationsProbe: { toolName: "old" } };
  const shared = { logProbe, streamNotificationsProbe: { toolName: "hello-log" } };
  expect(mergeConformanceInputs(shared, local)).toEqual(shared);
  expect(mergeConformanceInputs({ logProbe }, local)).toEqual({ logProbe });
});

it("uses the saved S128 tool over a local draft, including clearing", () => {
  const toolCallProbe = { toolName: "weather" };
  const local = {
    toolCallProbe,
    missingNameHeaderErrorCodeProbe: { toolName: "old" },
  };
  const shared = {
    toolCallProbe,
    missingNameHeaderErrorCodeProbe: { toolName: "hello" },
  };
  expect(mergeConformanceInputs(shared, local)).toEqual(shared);
  expect(mergeConformanceInputs({ toolCallProbe }, local)).toEqual({
    toolCallProbe,
  });
});

it("uses the saved S129 tool over a local draft, including clearing", () => {
  const local = { missingNameHeaderStatusProbe: { toolName: "old" } };
  const shared = { missingNameHeaderStatusProbe: { toolName: "hello" } };
  expect(mergeConformanceInputs(shared, local)).toEqual(shared);
  expect(mergeConformanceInputs({}, local)).toEqual({});
});

it("uses the saved S124 tool over a local draft, including clearing", () => {
  const local = { paramHeaderMismatchRejectedProbe: { toolName: "old" } };
  const shared = {
    paramHeaderMismatchRejectedProbe: { toolName: "hello-region" },
  };
  expect(mergeConformanceInputs(shared, local)).toEqual(shared);
  expect(mergeConformanceInputs({}, local)).toEqual({});
});

it("uses the shared insufficient-scope tool over a local one", () => {
  const shared = { insufficientScopeProbe: { toolName: "saved", scope: "a" } };
  const local = { insufficientScopeProbe: { toolName: "local", scope: "b" } };
  expect(mergeConformanceInputs(shared, local)).toEqual(shared);
  expect(mergeConformanceInputs({}, local)).toEqual({});
});

it("uses the Tasks picks saved with the server over local ones, and local ones only while none are saved", () => {
  const tasksProbe = { toolName: "job" };
  const local: ConformanceProbes = {
    tasksOverrides: { "tasks-inline-result": { toolName: "local" } },
  };
  const shared: ConformanceProbes = {
    tasksProbe,
    tasksOverrides: { "tasks-ttl-shape": { toolName: "saved" } },
  };
  expect(mergeConformanceInputs(shared, local)).toEqual(shared);
  // Nothing saved yet: picks an older build kept in the browser carry over.
  expect(mergeConformanceInputs({ tasksProbe }, local)).toEqual({
    tasksProbe,
    ...local,
  });
  expect(mergeConformanceInputs({ tasksProbe }, {})).toEqual({
    tasksProbe,
  });
});

it("keeps a cleared Tasks picks map saved with the server over local picks", () => {
  const local: ConformanceProbes = {
    tasksOverrides: { "tasks-inline-result": { toolName: "local" } },
  };
  const merged = mergeConformanceInputs({ tasksOverrides: {} }, local);
  expect(merged.tasksOverrides).toEqual({});
  expect(merged).toEqual({ tasksOverrides: {} });
  // A missing map is not a clear: the local picks are used.
  expect(mergeConformanceInputs({}, local)).toEqual(local);
});
