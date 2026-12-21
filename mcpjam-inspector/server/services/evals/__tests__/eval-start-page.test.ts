import { describe, expect, it, vi } from "vitest";

const ensureSessionMock = vi.hoisted(() => vi.fn());
vi.mock("../../../utils/built-in-tools/browser.js", () => ({
  ensureHostedConversationSession: (args: unknown) => ensureSessionMock(args),
}));
import { harnessFailureEvidenceOf } from "../../../utils/harness/harness-provider-error.js";
import type { BrowserSessionHandle } from "../../browserd/browser-session.js";
import type { BrowserdCommandResponse } from "../../browserd/browserd-codec.js";
import type { BrowserCommand } from "../../browserd/protocol.js";
import {
  openEvalStartPage,
  openIterationStartPage,
  iterationPage,
  START_PAGE_FAILED_CODE,
} from "../eval-start-page.js";
import { environmentPageFromLaunch } from "../environment-page.js";

const URL = "https://shop.example.com/";

function revision(n: number, hash = `h${n}`) {
  return { revision: n, hash, count: n, supported: true };
}

function ok(
  webmcpTools?: ReturnType<typeof revision>,
): BrowserdCommandResponse {
  return {
    status: "ok",
    bootId: "boot-1",
    result: { ok: true, ...(webmcpTools ? { webmcpTools } : {}) },
  } as BrowserdCommandResponse;
}

/** A handle whose daemon answers navigate, then each revision read in turn. */
function fakeBrowser(
  navigate: BrowserdCommandResponse,
  reads: BrowserdCommandResponse[] = [],
) {
  const sent: BrowserCommand[] = [];
  const sendCommand = vi.fn(async (command: BrowserCommand) => {
    sent.push(command);
    return command.action.kind === "navigate"
      ? navigate
      : (reads.shift() ?? ok());
  });
  const handle = {
    engine: "hosted",
    target: "sandbox",
    sessionId: "s1",
    bootId: "boot-1",
    client: { sendCommand, status: vi.fn() },
  } as unknown as BrowserSessionHandle;
  return { handle, sent, ensure: vi.fn(async () => handle) };
}

/** A clock that advances only when the opener sleeps. */
function clock() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}

describe("openEvalStartPage", () => {
  it("opens the page as the eval and waits for two equal tool reads", async () => {
    const browser = fakeBrowser(ok(revision(1)), [
      ok(revision(2)),
      ok(revision(2)),
    ]);
    const opened = await openEvalStartPage({
      startUrl: URL,
      ensure: browser.ensure,
      correlation: { iterationId: "it-1" },
      ...clock(),
    });

    expect(opened).toEqual({
      handle: browser.handle,
      revision: revision(2),
      toolsSettled: true,
    });
    expect(browser.sent.map((c) => c.action)).toEqual([
      { kind: "navigate", url: URL },
      { kind: "observe", mode: "webmcp_revision" },
      { kind: "observe", mode: "webmcp_revision" },
    ]);
    expect(browser.sent[0]).toMatchObject({
      source: "eval",
      correlation: { iterationId: "it-1" },
    });
  });

  it("starts the run with what the page offers when its tools never settle", async () => {
    let n = 1;
    const browser = fakeBrowser(ok(revision(n)));
    vi.mocked(browser.handle.client.sendCommand).mockImplementation(
      async (command: BrowserCommand) =>
        command.action.kind === "navigate"
          ? ok(revision(1))
          : ok(revision(++n)),
    );

    const opened = await openEvalStartPage({
      startUrl: URL,
      ensure: browser.ensure,
      waitMs: 1_000,
      ...clock(),
    });

    expect(opened.toolsSettled).toBe(false);
    // Reads at 250, 500 and 750 ms; none starts at the cap itself.
    expect(opened.revision?.revision).toBe(4);
  });

  it("gives each revision read only what is left of the cap", async () => {
    const browser = fakeBrowser(ok(revision(1)), [
      ok(revision(2)),
      ok(revision(2)),
    ]);
    await openEvalStartPage({
      startUrl: URL,
      ensure: browser.ensure,
      ...clock(),
    });

    const readTimeouts = vi
      .mocked(browser.handle.client.sendCommand)
      .mock.calls.filter(([command]) => command.action.kind === "observe")
      .map(([, , options]) => options?.timeoutMs);
    expect(readTimeouts).toEqual([4_750, 4_500]);
  });

  it("cuts a stalled revision read off at the cap", async () => {
    const time = clock();
    const browser = fakeBrowser(ok(revision(1)));
    vi.mocked(browser.handle.client.sendCommand).mockImplementation(
      async (command, _bootId, options) => {
        if (command.action.kind === "navigate") return ok(revision(1));
        // A read that never answers: it runs until its own timeout.
        await time.sleep(options?.timeoutMs ?? 75_000);
        throw new Error("The operation was aborted due to timeout");
      },
    );

    const opened = await openEvalStartPage({
      startUrl: URL,
      ensure: browser.ensure,
      ...time,
    });

    expect(opened).toEqual({
      handle: browser.handle,
      revision: revision(1),
      toolsSettled: false,
    });
    expect(time.now()).toBe(5_000);
  });

  it("does not wait on a daemon that cannot report a revision", async () => {
    const browser = fakeBrowser(ok());
    const opened = await openEvalStartPage({
      startUrl: URL,
      ensure: browser.ensure,
      ...clock(),
    });

    expect(opened).toEqual({ handle: browser.handle, toolsSettled: false });
    expect(browser.sent).toHaveLength(1);
  });

  it.each([
    [
      "a navigation the browser refused",
      {
        status: "ok",
        bootId: "boot-1",
        result: { ok: false, error: "net::ERR_NAME_NOT_RESOLVED" },
      } as BrowserdCommandResponse,
      /did not open: net::ERR_NAME_NOT_RESOLVED/,
    ],
    [
      "a browser that is busy",
      { status: "busy", bootId: "boot-1" } as BrowserdCommandResponse,
      /did not open: the browser answered "busy"/,
    ],
  ])("types %s as a set-up failure", async (_label, navigate, message) => {
    const browser = fakeBrowser(navigate);
    const error = await openEvalStartPage({
      startUrl: URL,
      ensure: browser.ensure,
      ...clock(),
    }).catch((e: unknown) => e);

    expect(String(error)).toMatch(message);
    expect(harnessFailureEvidenceOf(error)).toEqual({
      source: "sandbox_setup",
      code: START_PAGE_FAILED_CODE,
    });
  });

  it("types a browser that never started as a set-up failure", async () => {
    const error = await openEvalStartPage({
      startUrl: URL,
      ensure: async () => {
        throw new Error("desktop_not_advertised");
      },
      ...clock(),
    }).catch((e: unknown) => e);

    expect(String(error)).toMatch(/did not start: desktop_not_advertised/);
    expect(harnessFailureEvidenceOf(error)?.code).toBe(START_PAGE_FAILED_CODE);
  });

  it("lets a cancelled run's abort through untouched", async () => {
    const controller = new AbortController();
    const abort = new DOMException("aborted", "AbortError");
    const error = await openEvalStartPage({
      startUrl: URL,
      ensure: async () => {
        controller.abort(abort);
        throw abort;
      },
      signal: controller.signal,
      ...clock(),
    }).catch((e: unknown) => e);

    expect(error).toBe(abort);
  });
});

describe("openIterationStartPage", () => {
  const DESKTOP = {
    sandboxRowId: "row-desktop",
    sandboxId: "sbx-desktop",
    runtimeKind: "desktop-browser",
  };
  const base = {
    page: { startUrl: URL },
    harness: false,
    browserAdvertised: true,
    box: DESKTOP,
    bearer: "bearer",
    projectId: "project-1",
    iterationId: "iter-1",
  };

  it("does nothing for a run without a page, or a harness iteration", async () => {
    expect(
      await openIterationStartPage({ ...base, page: undefined }),
    ).toBeUndefined();
    expect(
      await openIterationStartPage({ ...base, harness: true }),
    ).toBeUndefined();
    expect(ensureSessionMock).not.toHaveBeenCalled();
  });

  it("refuses a page the run has no desktop browser for", async () => {
    const error = await openIterationStartPage({
      ...base,
      box: { ...DESKTOP, runtimeKind: "terminal" },
    }).catch((e: unknown) => e);
    expect(String(error)).toMatch(/got no browser to open it in/);
    expect(harnessFailureEvidenceOf(error)?.code).toBe(START_PAGE_FAILED_CODE);
  });

  it("starts the session the iteration's browser tools would start", async () => {
    const browser = fakeBrowser(ok());
    ensureSessionMock.mockResolvedValueOnce(browser.handle);

    const handle = await openIterationStartPage({
      ...base,
      browserProfileId: "prof-1",
    });

    expect(handle).toBe(browser.handle);
    expect(ensureSessionMock).toHaveBeenCalledWith({
      bearer: "bearer",
      projectId: "project-1",
      contextMode: "ephemeral",
      logicalSessionId: "iter-1",
      ownerKind: "eval_iteration",
      target: {
        kind: "sandbox",
        sandboxRowId: "row-desktop",
        sandboxId: "sbx-desktop",
        record: true,
      },
      browserProfileId: "prof-1",
    });
  });
});

describe("environmentPageFromLaunch", () => {
  it("prefers the page frozen on the run, then the launch's own field", () => {
    const frozen = { startUrl: "https://a.example.com/" };
    const fresh = { startUrl: "https://b.example.com/" };
    expect(
      environmentPageFromLaunch({
        configSnapshot: { environmentRef: { page: frozen } },
        environmentPage: fresh,
      }),
    ).toEqual(frozen);
    expect(environmentPageFromLaunch({ environmentPage: fresh })).toEqual(
      fresh,
    );
    expect(environmentPageFromLaunch({ configSnapshot: {} })).toBeUndefined();
    expect(environmentPageFromLaunch(undefined)).toBeUndefined();
  });
});

describe("iterationPage.guardInteraction", () => {
  const act = vi.fn(async (input: { verb: string }) => ({ did: input.verb }));
  const tools = () =>
    ({ browser_act: { execute: act }, browser_navigate: {} }) as never;
  const opened = async (page: {
    startUrl: string;
    allowInteraction?: boolean;
  }) => {
    ensureSessionMock.mockResolvedValueOnce(fakeBrowser(ok()).handle);
    const iteration = iterationPage(page);
    await iteration.open({
      harness: false,
      browserAdvertised: true,
      box: {
        sandboxRowId: "row-desktop",
        sandboxId: "sbx-desktop",
        runtimeKind: "desktop-browser",
      },
      bearer: "bearer",
      target: { projectId: "project-1" },
      iterationId: "iter-1",
    });
    return iteration;
  };
  const run = (guarded: unknown, verb: string) =>
    (
      guarded as {
        browser_act: { execute: (i: unknown, o: unknown) => unknown };
      }
    ).browser_act.execute({ verb }, {});

  it.each([
    "click",
    "type",
    "press",
    "drag",
    "select",
    "fill_form",
    "accept_dialog",
  ])("refuses %s without running it when interaction is off", async (verb) => {
    act.mockClear();
    const guarded = (await opened({ startUrl: URL })).guardInteraction(tools());
    expect(await run(guarded, verb)).toEqual({
      error: expect.stringMatching(
        new RegExp(`^interaction_not_allowed: .*"${verb}" was not run`),
      ),
    });
    expect(act).not.toHaveBeenCalled();
  });

  it("still scrolls, hovers and dismisses dialogs when interaction is off", async () => {
    const guarded = (await opened({ startUrl: URL })).guardInteraction(tools());
    expect(await run(guarded, "scroll")).toEqual({ did: "scroll" });
    expect(await run(guarded, "hover")).toEqual({ did: "hover" });
    expect(await run(guarded, "dismiss_dialog")).toEqual({
      did: "dismiss_dialog",
    });
  });

  it("leaves the tools alone when interaction is on, or there is no page", async () => {
    const allowed = await opened({ startUrl: URL, allowInteraction: true });
    const set = tools();
    expect(allowed.guardInteraction(set)).toBe(set);
    expect(iterationPage(undefined).guardInteraction(set)).toBe(set);
  });
});

describe("iterationPage.evidence", () => {
  it("grades a run with a page but no open session (a harness) as before", () => {
    const calls = [[{ toolName: "browser_observe", arguments: {} }]];
    expect(iterationPage({ startUrl: URL }).evidence(calls, {})).toBe(calls);
  });
});

describe("openEvalStartPage after the page opened", () => {
  it("starts the run when a tool-revision read is rejected", async () => {
    const browser = fakeBrowser(ok(revision(1)));
    vi.mocked(browser.handle.client.sendCommand).mockImplementation(
      async (command: BrowserCommand) => {
        if (command.action.kind === "navigate") return ok(revision(1));
        throw new Error("socket hang up");
      },
    );

    const opened = await openEvalStartPage({
      startUrl: URL,
      ensure: browser.ensure,
      ...clock(),
    });

    expect(opened).toEqual({
      handle: browser.handle,
      revision: revision(1),
      toolsSettled: false,
    });
  });
});
