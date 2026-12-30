import { beforeAll, afterAll } from "vitest";
import { watchListeners } from "./test-resources.mjs";

const timers = () =>
  process
    .getActiveResourcesInfo()
    .filter((type) => type === "Timeout" || type === "Immediate").length;

// Sample inside matching hooks so Vitest's own hook timeout cancels out.
let start;
let before;
let restore;
beforeAll(() => {
  restore =
    typeof window === "undefined"
      ? []
      : [watchListeners(window), watchListeners(document)];
  before = timers();
  start = process.cpuUsage();
});

afterAll(({}, file) => {
  if (!start) return;
  const { user, system } = process.cpuUsage(start);
  file.meta.resources = {
    cpu: (user + system) / 1000,
    timers: timers() - before,
    listeners: restore.length ? restore.reduce((n, end) => n + end(), 0) : null,
  };
});
