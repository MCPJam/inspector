import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  countLiveHolders,
  startHolderWatchdog,
} from "../../bin/holder-watchdog.mjs";

function holdersDir(pids) {
  const dir = mkdtempSync(join(tmpdir(), "mcpjam-holders-"));
  for (const pid of pids) {
    writeFileSync(join(dir, `${pid}.json`), JSON.stringify({ pid }));
  }
  return dir;
}

test("counts live holders and deletes the files of exited processes", () => {
  const dir = holdersDir([101, 202]);
  try {
    const live = countLiveHolders(dir, (pid) => pid === 101);
    assert.equal(live, 1);
    assert.deepEqual(readdirSync(dir), ["101.json"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing directory counts as no holders", () => {
  assert.equal(countLiveHolders(join(tmpdir(), "does-not-exist-mcpjam")), 0);
});

test("falls back to the file name when a holder file is unreadable", () => {
  const dir = holdersDir([]);
  try {
    writeFileSync(join(dir, "303.json"), "{not json");
    assert.equal(countLiveHolders(dir, (pid) => pid === 303), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The watchdog's checks run on timers. Real ones run late on a loaded CI
// runner and miss a fixed wait, so these tests drive mocked timers instead,
// 10 ms at a time: a mocked tick doesn't run a timer scheduled during it.
const advance = (t, ms) => {
  for (let elapsed = 0; elapsed < ms; elapsed += 10) t.mock.timers.tick(10);
};

test("stops only after two checks in a row with no live holder", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dir = holdersDir([101]);
  let alive = true;
  let idle = 0;
  const stop = startHolderWatchdog({
    dir,
    onIdle: () => {
      idle += 1;
    },
    isAlive: () => alive,
    intervalMs: 10,
    firstCheckDelayMs: 0,
  });
  try {
    advance(t, 40);
    assert.equal(idle, 0, "a live holder keeps MCPJam up");
    alive = false;
    advance(t, 60);
    assert.equal(idle, 1, "onIdle runs once");
  } finally {
    stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a holder that arrives between checks restarts the two-check count", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dir = holdersDir([]);
  let idle = 0;
  const stop = startHolderWatchdog({
    dir,
    onIdle: () => {
      idle += 1;
    },
    isAlive: () => true,
    intervalMs: 100,
    firstCheckDelayMs: 0,
  });
  try {
    // The first check finds no holder: one idle check so far.
    advance(t, 30);
    const holder = join(dir, "404.json");
    writeFileSync(holder, JSON.stringify({ pid: 404 }));
    advance(t, 250);
    assert.equal(idle, 0, "a live holder keeps MCPJam up");

    rmSync(holder);
    // One check after the holder leaves is not enough. If the count had not
    // restarted, the idle check from before would make this the second.
    advance(t, 60);
    assert.equal(idle, 0, "the earlier idle check was not forgotten");
    advance(t, 300);
    assert.equal(idle, 1, "two idle checks in a row stop MCPJam");
  } finally {
    stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
