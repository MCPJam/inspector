import { compileRecordedAppCase } from "@mcpjam/sdk/contract";
import {
  interactActionToScriptedStep,
  widgetAssertionToStepAssertion,
} from "../../services/browser-session-context";
import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { build } from "esbuild";
import {
  McpAppBrowserHarness,
  DEFAULT_VIEWPORT,
  ChromiumNotInstalledError,
  cspSourceMatchesUrl,
  injectCspMeta,
  isBlockedEgressHost,
  isChromiumInstalled,
  pushBoundedDiagnostic,
  MAX_DIAGNOSTIC_ENTRIES,
  MAX_DIAGNOSTIC_ENTRY_CHARS,
  type McpAppBrowserHarnessOptions,
} from "../mcp-app-browser-harness";

/**
 * Bundle a guest widget fixture (TS using the real ext-apps App SDK) into a
 * self-contained browser IIFE, then wrap it as widget HTML. Using the real
 * guest SDK exercises the actual ui/initialize handshake against the harness's
 * production host bridge.
 */
async function bundleGuest(source: string): Promise<string> {
  const r = await build({
    stdin: { contents: source, resolveDir: process.cwd(), loader: "ts" },
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  return r.outputFiles[0].text;
}

function guestHtml(js: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><script>${js}</script></body></html>`;
}

// The full-width App centers this guest button at (640,420).
const BUTTON_GUEST_CLICK: [number, number] = [640, 420];
const BUTTON_GUEST_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-button", version: "1.0.0" });
(async () => {
  await app.connect();
  const b = document.createElement("button");
  b.id = "ok";
  b.textContent = "Reserve seat";
  b.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:200px;height:60px;font-size:18px";
  b.addEventListener("click", () => {
    app.callServerTool({ name: "reserve", arguments: { seat: 12 } }).catch(() => {});
  });
  document.body.appendChild(b);
})();
`;

// A guest that completes the handshake but paints nothing -> blank_screenshot.
const BLANK_GUEST_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-blank", version: "1.0.0" });
app.connect().catch(() => {});
`;

// A guest that handshakes immediately but only PAINTS after a delay — mimics a
// data/CDN-driven widget (e.g. Excalidraw) that finishes loading well after the
// bridge handshake completes. The blank-first-frame must not classify as blank.
const DELAYED_PAINT_GUEST_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-delayed", version: "1.0.0" });
(async () => {
  await app.connect();
  await new Promise((r) => setTimeout(r, 600));
  const d = document.createElement("div");
  d.textContent = "painted late";
  d.style.cssText = "font-size:40px;padding:60px";
  document.body.appendChild(d);
})();
`;

// Plain HTML with no guest SDK: paints text but never handshakes -> bridge_timeout.
const STATIC_NO_BRIDGE_HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body><p style="font-size:24px;padding:20px">Static content, no bridge handshake</p></body></html>`;

// A guest exercising scripted interaction steps: a text input (by testId), a
// "Save" button (by role+name) that reveals "Saved!" text and calls a server
// tool. Drives the runScriptedStep selector + assertion paths.
const SCRIPTED_GUEST_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-scripted", version: "1.0.0" });
(async () => {
  await app.connect();
  const input = document.createElement("input");
  input.setAttribute("data-testid", "name");
  input.style.cssText = "display:block;font-size:18px;margin:20px";
  document.body.appendChild(input);

  const status = document.createElement("div");
  status.id = "status";
  status.style.cssText = "font-size:24px;padding:20px";
  document.body.appendChild(status);

  const btn = document.createElement("button");
  btn.textContent = "Save";
  btn.style.cssText = "font-size:18px;padding:10px;margin:20px";
  btn.addEventListener("click", () => {
    status.textContent = "Saved!";
    app.callServerTool({ name: "persist", arguments: {} }).catch(() => {});
  });
  document.body.appendChild(btn);
})();
`;

// A guest whose button sends a `ui/message` follow-up (the MCP Apps affordance
// for a widget to add a user message to the chat). Drives the harness's
// onSendFollowUp capture path.
const FOLLOWUP_GUEST_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-followup", version: "1.0.0" });
(async () => {
  await app.connect();
  if (document.modelContext) await document.modelContext.registerTool({
    name: "send_followup",
    description: "Send one follow-up",
    inputSchema: { type: "object", properties: {} },
    execute: async () => {
      const nonce = Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) => byte.toString(16).padStart(2, "0")).join("");
      await app.sendMessage({ role: "user", content: [{ type: "text", text: nonce }] });
      return { accepted: true };
    },
  });
  const btn = document.createElement("button");
  btn.textContent = "Show cart";
  btn.style.cssText = "font-size:18px;padding:10px;margin:20px";
  btn.addEventListener("click", () => {
    app.sendMessage({
      role: "user",
      content: [{ type: "text", text: "Show my cart" }],
    }).catch(() => {});
  });
  document.body.appendChild(btn);
})();
`;

let buttonHtml = "";
let blankHtml = "";
let delayedHtml = "";
let scriptedHtml = "";
let followupHtml = "";

beforeAll(async () => {
  buttonHtml = guestHtml(await bundleGuest(BUTTON_GUEST_SRC));
  blankHtml = guestHtml(await bundleGuest(BLANK_GUEST_SRC));
  delayedHtml = guestHtml(await bundleGuest(DELAYED_PAINT_GUEST_SRC));
  scriptedHtml = guestHtml(await bundleGuest(SCRIPTED_GUEST_SRC));
  followupHtml = guestHtml(await bundleGuest(FOLLOWUP_GUEST_SRC));
}, 60_000);

const harnesses: McpAppBrowserHarness[] = [];
function makeHarness(
  overrides: Partial<McpAppBrowserHarnessOptions> = {}
): McpAppBrowserHarness & { calls: Array<{ name: string }> } {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const callTool = vi.fn(
    async (_serverId: string, name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return { content: [{ type: "text", text: "ok" }] };
    }
  );
  const h = new McpAppBrowserHarness({
    callTool,
    readResource: vi.fn(),
    // Small paintTimeoutMs keeps the genuinely-blank fixture fast (it waits the
    // whole paint budget before concluding blank).
    budgets: {
      renderTimeoutMs: 1200,
      settleTimeoutMs: 1200,
      paintTimeoutMs: 800,
    },
    ...overrides,
  }) as McpAppBrowserHarness & { calls: typeof calls };
  h.calls = calls;
  harnesses.push(h);
  return h;
}

afterEach(async () => {
  while (harnesses.length) {
    await harnesses.pop()!.dispose();
  }
});

// Render/interaction/CSP suites below launch a real Chromium; run them only
// where one is installed (CI + the hosted image), skip in browser-less envs.
// The "Chromium gating" suite is intentionally NOT gated — it mocks the
// missing-binary path and must always run.
const CHROMIUM_AVAILABLE = await isChromiumInstalled();

describe("McpAppBrowserHarness — Chromium gating", () => {
  it("records browser_unavailable when Chromium is not installed", async () => {
    // Force the binary-missing path by overriding the launcher loader.
    class NoChromiumHarness extends McpAppBrowserHarness {
      protected async loadChromium() {
        return {
          executablePath: () => "/nonexistent/path/to/chromium",
          launch: async () => {
            throw new Error("should not launch");
          },
        } as never;
      }
    }
    const h = new NoChromiumHarness({
      callTool: async () => ({ content: [] }),
      readResource: vi.fn(),
    });
    harnesses.push(h);
    const obs = await h.renderWidget({
      toolCallId: "tc-x",
      toolName: "show",
      serverId: "s1",
      html: "<html><body>hi</body></html>",
    });
    expect(obs.status).toBe("browser_unavailable");
    expect(ChromiumNotInstalledError).toBeTypeOf("function");
  });
});

describe("McpAppBrowserHarness — collectVideo (fail-soft + idempotent)", () => {
  it("returns null when the harness never launched, and stays a no-op", async () => {
    const h = new McpAppBrowserHarness({
      callTool: async () => ({ content: [] }),
      readResource: vi.fn(),
    });
    harnesses.push(h);
    // No render → no page/video → null, never throws.
    expect(await h.collectVideo()).toBeNull();
    // Memoized: a second call (and a later dispose) is a safe no-op.
    expect(await h.collectVideo()).toBeNull();
    await expect(h.dispose()).resolves.toBeUndefined();
    expect(await h.collectVideo()).toBeNull();
  });
});

describe.skipIf(!CHROMIUM_AVAILABLE)("McpAppBrowserHarness — render classification", () => {
  it("classifies a handshaking, painting widget as rendered", async () => {
    const h = makeHarness();
    const obs = await h.renderWidget({
      toolCallId: "tc-1",
      toolName: "show_seats",
      serverId: "s1",
      html: buttonHtml,
      resourceUri: "ui://widget/seats",
    });
    expect(obs.status).toBe("rendered");
    expect(obs.bridgeInitialized).toBe(true);
    expect(obs.screenshotBase64 && obs.screenshotBase64.length).toBeGreaterThan(
      0
    );
    // screenshot within the byte budget (256 KiB default).
    const bytes = Buffer.from(obs.screenshotBase64!, "base64").byteLength;
    expect(bytes).toBeLessThanOrEqual(256 * 1024);
  }, 30_000);

  it("records a .webm and collectVideo returns its non-empty bytes", async () => {
    // The ONLY test that exercises the real Playwright close-then-read ordering
    // in collectVideo (capture video ref → close context to flush → readFile).
    const h = makeHarness();
    const obs = await h.renderWidget({
      toolCallId: "tc-vid",
      toolName: "show_seats",
      serverId: "s1",
      html: buttonHtml,
      resourceUri: "ui://widget/seats",
    });
    expect(obs.status).toBe("rendered");

    const video = await h.collectVideo();
    expect(video).not.toBeNull();
    expect(video!.byteLength).toBeGreaterThan(0);
    // WebM/Matroska EBML magic — proves a real, decodable container was flushed.
    expect(Array.from(video!.subarray(0, 4))).toEqual([0x1a, 0x45, 0xdf, 0xa3]);

    // Idempotent: a second call returns the cached bytes (context already closed).
    const again = await h.collectVideo();
    expect(again).toEqual(video);
  }, 30_000);

  it("classifies static HTML that never handshakes as bridge_timeout", async () => {
    const h = makeHarness();
    const obs = await h.renderWidget({
      toolCallId: "tc-2",
      toolName: "static",
      serverId: "s1",
      html: STATIC_NO_BRIDGE_HTML,
    });
    expect(obs.status).toBe("bridge_timeout");
    expect(obs.bridgeInitialized).toBe(false);
  }, 30_000);

  it("classifies a handshaking-but-empty widget as blank_screenshot", async () => {
    const h = makeHarness();
    const obs = await h.renderWidget({
      toolCallId: "tc-3",
      toolName: "blank",
      serverId: "s1",
      html: blankHtml,
    });
    expect(obs.status).toBe("blank_screenshot");
    expect(obs.bridgeInitialized).toBe(true);
  }, 30_000);

  it("still classifies blank when the settle wait can outlast the paint budget", async () => {
    // paintTimeoutMs <= settleTimeoutMs: the upfront networkidle wait could
    // consume the whole budget. The paint poll must still run at least once and
    // decide on a real frame — otherwise a blank widget falls through to
    // "rendered". (Pins the Bugbot "paint deadline before polling" fix.)
    const h = makeHarness({
      budgets: {
        renderTimeoutMs: 1200,
        settleTimeoutMs: 1200,
        paintTimeoutMs: 1,
      },
    });
    const obs = await h.renderWidget({
      toolCallId: "tc-3b",
      toolName: "blank",
      serverId: "s1",
      html: blankHtml,
    });
    expect(obs.status).toBe("blank_screenshot");
    expect(obs.bridgeInitialized).toBe(true);
  }, 30_000);

  it("waits for a late paint instead of snapshotting a blank first frame", async () => {
    // The widget handshakes immediately but only paints ~600ms later. Sampling
    // blankness the instant the bridge handshakes (the old behavior) would
    // mislabel it blank_screenshot; the paint budget must let it settle so a
    // data/CDN-driven widget isn't a false negative based on load timing.
    const h = makeHarness({
      budgets: {
        renderTimeoutMs: 1500,
        settleTimeoutMs: 1200,
        paintTimeoutMs: 3000,
      },
    });
    const obs = await h.renderWidget({
      toolCallId: "tc-late",
      toolName: "late",
      serverId: "s1",
      html: delayedHtml,
    });
    expect(obs.status).toBe("rendered");
    expect(obs.bridgeInitialized).toBe(true);
  }, 30_000);

  it("tears down a non-kept widget before mounting the next one", async () => {
    const h = makeHarness();
    // First widget rendered without keepMounted -> must be torn down in-page.
    const first = await h.renderWidget({
      toolCallId: "seq-1",
      toolName: "first",
      serverId: "s1",
      html: buttonHtml,
    });
    expect(first.status).toBe("rendered");
    expect(h.hasRenderedWidget()).toBe(false);

    // A second render in the same page mounts cleanly (prior bridge disposed).
    const second = await h.renderWidget({
      toolCallId: "seq-2",
      toolName: "second",
      serverId: "s1",
      html: buttonHtml,
      keepMounted: true,
    });
    expect(second.status).toBe("rendered");
    expect(h.hasRenderedWidget()).toBe(true);
    const page = (h as unknown as { page: import("playwright").Page }).page;
    expect(await page.locator("[data-host-workspace-app-panel] iframe").count()).toBe(1);
    expect(await page.locator("iframe").count()).toBe(1);
    expect(await page.locator("[data-widget-placeholder]").count()).toBe(1);
    expect(await page.locator("[data-widget-placeholder]").isVisible()).toBe(false);
    expect(await page.locator("h1, ol").count()).toBe(0);
    const panelBox = await page.locator("[data-host-workspace-app-panel]").boundingBox();
    expect(panelBox).toMatchObject({ x: 0, width: DEFAULT_VIEWPORT.width });

  }, 30_000);

  it("reports screenshot_failed when the frame can't fit the byte budget", async () => {
    // A 1-byte cap is unsatisfiable even at the lowest JPEG quality, so
    // captureScreenshot throws and the render fails closed rather than emit an
    // oversized image.
    const h = makeHarness({
      budgets: {
        renderTimeoutMs: 1200,
        settleTimeoutMs: 600,
        screenshotMaxBytes: 1,
      },
    });
    const obs = await h.renderWidget({
      toolCallId: "tiny-1",
      toolName: "show_seats",
      serverId: "flights",
      html: buttonHtml,
      keepMounted: true,
    });
    expect(obs.status).toBe("screenshot_failed");
    expect(obs.screenshotBase64).toBeUndefined();
    // A failed render is not kept mounted.
    expect(h.getMountedWidgetId()).toBeNull();
    expect(h.hasRenderedWidget()).toBe(false);
  }, 30_000);
});

describe.skipIf(!CHROMIUM_AVAILABLE)("McpAppBrowserHarness — interaction", () => {
  it("dispatches a widget-initiated tools/call from a click", async () => {
    const h = makeHarness();
    const render = await h.renderWidget({
      toolCallId: "tc-int",
      toolName: "show_seats",
      serverId: "flights",
      html: buttonHtml,
      keepMounted: true,
    });
    expect(render.status).toBe("rendered");
    expect(h.hasRenderedWidget()).toBe(true);

    const result = await h.executeAction({
      toolCallId: "tc-int",
      action: { action: "left_click", coordinate: BUTTON_GUEST_CLICK },
    });

    expect(result.widgetToolCalls.length).toBe(1);
    expect(result.widgetToolCalls[0]).toMatchObject({
      name: "reserve",
      ok: true,
    });
    expect(
      result.screenshotBase64 && result.screenshotBase64.length
    ).toBeGreaterThan(0);
    // dispatched through the injected callTool with the widget's serverId.
    expect(h.calls).toEqual([{ name: "reserve", args: { seat: 12 } }]);
  }, 30_000);

  it("returns 'no_rendered_widget' when acting on an unmounted tool call", async () => {
    const h = makeHarness();
    // Launch via a cheap render so the page exists, but don't keep it mounted.
    await h.renderWidget({
      toolCallId: "tc-gone",
      toolName: "show",
      serverId: "s1",
      html: blankHtml,
    });
    const result = await h.executeAction({
      toolCallId: "tc-gone",
      action: { action: "screenshot" },
    });
    expect(result.note).toBe("no_rendered_widget");
    expect(result.widgetToolCalls).toEqual([]);
  }, 30_000);

  it("drops the prior kept widget's mount on a second kept render", async () => {
    const h = makeHarness();
    await h.renderWidget({
      toolCallId: "kept-1",
      toolName: "first",
      serverId: "s1",
      html: buttonHtml,
      keepMounted: true,
    });
    await h.renderWidget({
      toolCallId: "kept-2",
      toolName: "second",
      serverId: "s1",
      html: buttonHtml,
      keepMounted: true,
    });
    // The page shows only kept-2 now; acting on kept-1 must NOT drive it.
    const stale = await h.executeAction({
      toolCallId: "kept-1",
      action: { action: "left_click", coordinate: BUTTON_GUEST_CLICK },
    });
    expect(stale.note).toBe("no_rendered_widget");
    // kept-2 is the live widget.
    const live = await h.executeAction({
      toolCallId: "kept-2",
      action: { action: "left_click", coordinate: BUTTON_GUEST_CLICK },
    });
    expect(live.widgetToolCalls.map((c) => c.name)).toEqual(["reserve"]);
  }, 30_000);

  it("force-dismisses the widget once the per-widget step cap is reached", async () => {
    const h = makeHarness({
      budgets: {
        renderTimeoutMs: 1200,
        settleTimeoutMs: 600,
        maxBrowserStepsPerWidget: 1,
      },
    });
    const render = await h.renderWidget({
      toolCallId: "cap-1",
      toolName: "show_seats",
      serverId: "flights",
      html: buttonHtml,
      keepMounted: true,
    });
    expect(render.status).toBe("rendered");
    // getMountedWidgetId is the single source of truth for the live widget.
    expect(h.getMountedWidgetId()).toBe("cap-1");

    // First action consumes the only allowed step.
    const first = await h.executeAction({
      toolCallId: "cap-1",
      action: { action: "left_click", coordinate: BUTTON_GUEST_CLICK },
    });
    expect(first.note).toBeUndefined();

    // Second action is over the step cap -> force-dismiss + distinct note.
    const second = await h.executeAction({
      toolCallId: "cap-1",
      action: { action: "screenshot" },
    });
    expect(second.note).toBe("step_budget_exceeded");
    // The widget is torn down: no longer live, and further actions no-op.
    expect(h.getMountedWidgetId()).toBeNull();
    expect(h.hasRenderedWidget()).toBe(false);
    const third = await h.executeAction({
      toolCallId: "cap-1",
      action: { action: "screenshot" },
    });
    expect(third.note).toBe("no_rendered_widget");
  }, 30_000);
});

describe.skipIf(!CHROMIUM_AVAILABLE)("McpAppBrowserHarness — unmount network-allowance lifecycle", () => {
  const sourcesOf = (h: McpAppBrowserHarness) =>
    (h as unknown as { widgetCspSources: string[] }).widgetCspSources;

  it("keeps the live widget's declared origins when a STALE tool-call is dismissed", async () => {
    const h = makeHarness();
    await h.renderWidget({
      toolCallId: "live-1",
      toolName: "show",
      serverId: "srv",
      html: buttonHtml,
      cspMeta: { connect_domains: ["https://api.allowed.invalid"] },
      keepMounted: true,
    });
    expect(h.getMountedWidgetId()).toBe("live-1");
    expect(sourcesOf(h)).toContain("https://api.allowed.invalid");

    // Dismissing a tool-call that is NOT the live mount (e.g. a carried id that
    // was already replaced) must not strip the current widget's allowances —
    // otherwise its subsequent subresource fetches abort at the route gate.
    await h.dismissWidget("stale-never-mounted");
    expect(h.getMountedWidgetId()).toBe("live-1");
    expect(sourcesOf(h)).toContain("https://api.allowed.invalid");

    // Dismissing the actual live widget DOES clear them (fail closed).
    await h.dismissWidget("live-1");
    expect(h.getMountedWidgetId()).toBeNull();
    expect(sourcesOf(h)).toEqual([]);
  }, 30_000);
});

describe("cspSourceMatchesUrl — CSP host-source matching", () => {
  const u = (s: string) => new URL(s);

  it("matches exact origins and rejects scheme/host mismatches", () => {
    expect(
      cspSourceMatchesUrl("https://esm.sh", u("https://esm.sh/react"))
    ).toBe(true);
    expect(
      cspSourceMatchesUrl("https://esm.sh", u("http://esm.sh/react"))
    ).toBe(false);
    expect(
      cspSourceMatchesUrl("https://esm.sh", u("https://evil.sh/react"))
    ).toBe(false);
  });

  it("matches wildcard subdomains but not the bare apex", () => {
    const src = "https://*.excalidraw.com";
    expect(
      cspSourceMatchesUrl(src, u("https://cdn.excalidraw.com/a.woff2"))
    ).toBe(true);
    expect(cspSourceMatchesUrl(src, u("https://a.b.excalidraw.com/x"))).toBe(
      true
    );
    expect(cspSourceMatchesUrl(src, u("https://excalidraw.com/x"))).toBe(false);
    expect(cspSourceMatchesUrl(src, u("https://notexcalidraw.com/x"))).toBe(
      false
    );
  });

  it("scheme-less host-sources match http(s)/ws(s) on that host only", () => {
    expect(cspSourceMatchesUrl("esm.sh", u("https://esm.sh/x"))).toBe(true);
    expect(cspSourceMatchesUrl("esm.sh", u("http://esm.sh/x"))).toBe(true);
    expect(cspSourceMatchesUrl("esm.sh", u("wss://esm.sh/socket"))).toBe(true);
    expect(cspSourceMatchesUrl("esm.sh", u("ftp://esm.sh/x"))).toBe(false);
    expect(cspSourceMatchesUrl("esm.sh", u("https://other.sh/x"))).toBe(false);
  });

  it("scheme-only sources allow any host on that scheme", () => {
    expect(cspSourceMatchesUrl("https:", u("https://anything.example/x"))).toBe(
      true
    );
    expect(cspSourceMatchesUrl("https:", u("http://anything.example/x"))).toBe(
      false
    );
  });

  it("honors ports (explicit, wildcard, and scheme defaults)", () => {
    expect(
      cspSourceMatchesUrl("https://cdn.x.io:8443", u("https://cdn.x.io:8443/a"))
    ).toBe(true);
    expect(
      cspSourceMatchesUrl("https://cdn.x.io:8443", u("https://cdn.x.io/a"))
    ).toBe(false);
    expect(
      cspSourceMatchesUrl("https://cdn.x.io:443", u("https://cdn.x.io/a"))
    ).toBe(true);
    expect(
      cspSourceMatchesUrl("https://cdn.x.io:*", u("https://cdn.x.io:9999/a"))
    ).toBe(true);
  });

  it("treats an omitted source port as the scheme default only (not any port)", () => {
    // CSP: a source without a port matches only the URL scheme's default port.
    expect(
      cspSourceMatchesUrl(
        "https://api.example.com",
        u("https://api.example.com/x")
      )
    ).toBe(true);
    expect(
      cspSourceMatchesUrl(
        "https://api.example.com",
        u("https://api.example.com:443/x")
      )
    ).toBe(true);
    expect(
      cspSourceMatchesUrl(
        "https://api.example.com",
        u("https://api.example.com:8443/x")
      )
    ).toBe(false);
    // http default is 80.
    expect(cspSourceMatchesUrl("http://h.io", u("http://h.io/x"))).toBe(true);
    expect(cspSourceMatchesUrl("http://h.io", u("http://h.io:8080/x"))).toBe(
      false
    );
  });

  it("ignores paths in host-sources (origin-granular gate)", () => {
    expect(
      cspSourceMatchesUrl(
        "https://cdn.x.io/assets/",
        u("https://cdn.x.io/other/file.js")
      )
    ).toBe(true);
  });

  it("never matches quoted keywords or empty sources", () => {
    expect(cspSourceMatchesUrl("'self'", u("https://esm.sh/x"))).toBe(false);
    expect(cspSourceMatchesUrl("'unsafe-inline'", u("https://esm.sh/x"))).toBe(
      false
    );
    expect(cspSourceMatchesUrl("", u("https://esm.sh/x"))).toBe(false);
  });
});

describe("isBlockedEgressHost — SSRF guard", () => {
  it("ALWAYS blocks cloud metadata + link-local, in both modes", () => {
    for (const blockPrivate of [false, true]) {
      // The crown-jewel target: cloud instance metadata.
      expect(isBlockedEgressHost("169.254.169.254", blockPrivate)).toBe(true);
      expect(isBlockedEgressHost("169.254.0.1", blockPrivate)).toBe(true);
      expect(isBlockedEgressHost("metadata.google.internal", blockPrivate)).toBe(
        true
      );
      // IPv6 link-local + IPv4-mapped link-local + unspecified.
      expect(isBlockedEgressHost("[fe80::1]", blockPrivate)).toBe(true);
      expect(
        isBlockedEgressHost("[::ffff:169.254.169.254]", blockPrivate)
      ).toBe(true);
      expect(isBlockedEgressHost("0.0.0.0", blockPrivate)).toBe(true);
      expect(isBlockedEgressHost("[::]", blockPrivate)).toBe(true);
    }
  });

  it("blocks loopback/private/CGNAT/ULA only in hosted mode", () => {
    const internal = [
      "127.0.0.1",
      "localhost",
      "10.1.2.3",
      "192.168.1.10",
      "172.16.0.1",
      "172.31.255.255",
      "100.64.0.1", // CGNAT
      "[::1]", // IPv6 loopback
      "[fd00::1]", // IPv6 ULA
    ];
    for (const host of internal) {
      expect(isBlockedEgressHost(host, true)).toBe(true); // hosted: blocked
      expect(isBlockedEgressHost(host, false)).toBe(false); // local: allowed
    }
    // A public range neighbour of the private blocks stays allowed in hosted.
    expect(isBlockedEgressHost("172.32.0.1", true)).toBe(false);
    expect(isBlockedEgressHost("11.0.0.1", true)).toBe(false);
  });

  it("never blocks ordinary public hosts", () => {
    for (const blockPrivate of [false, true]) {
      expect(isBlockedEgressHost("esm.sh", blockPrivate)).toBe(false);
      expect(isBlockedEgressHost("cdn.excalidraw.com", blockPrivate)).toBe(
        false
      );
      expect(isBlockedEgressHost("8.8.8.8", blockPrivate)).toBe(false);
    }
  });
});

describe("injectCspMeta", () => {
  it("inserts the policy as the first child of <head>", () => {
    const out = injectCspMeta(
      "<!doctype html><html><head><title>x</title></head><body></body></html>",
      "default-src 'self'"
    );
    expect(out).toContain(
      `<head><meta http-equiv="Content-Security-Policy" content="default-src 'self'">`
    );
    // Must precede any resource-bearing tag it governs.
    expect(out.indexOf("Content-Security-Policy")).toBeLessThan(
      out.indexOf("<title>")
    );
  });

  it("synthesizes a <head> when the document omits one", () => {
    expect(
      injectCspMeta("<html><body>x</body></html>", "default-src 'none'")
    ).toContain(
      `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'"></head>`
    );
    // No <html> at all: prepend so document.write still parses it first.
    expect(injectCspMeta("<p>x</p>", "default-src 'none'")).toBe(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'"><p>x</p>`
    );
  });

  it("escapes attribute-breaking chars so widget metadata can't corrupt the policy", () => {
    // A `"` in widget-derived CSP content must not break out of content="…"
    // and truncate/disable the injected policy (or inject sibling markup).
    const out = injectCspMeta(
      "<!doctype html><html><head></head><body></body></html>",
      `connect-src 'self' https://x"></head><script>alert(1)</script>`
    );
    expect(out).not.toContain(`x"></head>`); // no real breakout
    expect(out).not.toContain("<script>alert(1)</script>"); // not injected as markup
    expect(out).toContain("&quot;");
    expect(out).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    // Single quotes are valid inside a double-quoted attribute -> left as-is.
    expect(out).toContain("connect-src 'self'");
  });
});

describe.skipIf(!CHROMIUM_AVAILABLE)("McpAppBrowserHarness — widget-declared CSP enforcement", () => {
  // Guest that probes three origins via fetch (a connect-src concern) the
  // instant it parses — before the bridge — so the injected <meta> CSP (first
  // in <head>) governs them. `.invalid` is a reserved TLD (RFC 2606): a
  // CSP-allowed probe leaves the machine and merely fails DNS, while a
  // CSP-blocked probe never makes a network attempt and logs a violation.
  const PROBE_GUEST_SRC = `
fetch("https://conn-ok.invalid/a").catch(() => {});
fetch("https://res-only.invalid/b").catch(() => {});
fetch("https://nope.invalid/c").catch(() => {});
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-csp", version: "1.0.0" });
(async () => {
  await app.connect();
  const d = document.createElement("div");
  d.textContent = "csp fixture";
  d.style.cssText = "font-size:32px;padding:40px";
  document.body.appendChild(d);
})();
`;

  // Single-origin probe used for the undeclared-default and reset cases.
  const ONE_PROBE_GUEST_SRC = `
fetch("https://anywhere.invalid/x").catch(() => {});
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-csp1", version: "1.0.0" });
(async () => {
  await app.connect();
  const d = document.createElement("div");
  d.textContent = "csp1 fixture";
  d.style.cssText = "font-size:32px;padding:40px";
  document.body.appendChild(d);
})();
`;

  let probeHtml = "";
  let oneProbeHtml = "";
  beforeAll(async () => {
    probeHtml = guestHtml(await bundleGuest(PROBE_GUEST_SRC));
    oneProbeHtml = guestHtml(await bundleGuest(ONE_PROBE_GUEST_SRC));
  }, 60_000);

  it("enforces directive separation: fetch obeys connect_domains, not resource_domains", async () => {
    const h = makeHarness();
    const obs = await h.renderWidget({
      toolCallId: "csp-1",
      toolName: "show_widget",
      serverId: "srv",
      html: probeHtml,
      cspMeta: {
        connect_domains: ["https://conn-ok.invalid"],
        resource_domains: ["https://res-only.invalid"],
      },
    });
    expect(obs.status).toBe("rendered");
    const errs = (obs.consoleErrors ?? []).join("\n");
    // The "Refused to connect to '<url>'" prefix names the BLOCKED url itself
    // (so it can't be confused with conn-ok appearing in the echoed directive).
    expect(errs).toMatch(/Connecting to 'https:\/\/res-only\.invalid/);
    expect(errs).toMatch(/Connecting to 'https:\/\/nope\.invalid/);
    // connect_domains origin is permitted by connect-src -> no CSP violation.
    expect(errs).not.toMatch(/Connecting to 'https:\/\/conn-ok\.invalid/);
  }, 30_000);

  it("policies undeclared widgets with the SEP restrictive default", async () => {
    const h = makeHarness();
    const obs = await h.renderWidget({
      toolCallId: "csp-default",
      toolName: "show_widget",
      serverId: "srv",
      html: oneProbeHtml,
      // no cspMeta -> widget-declared default: connect-src 'self' + loopback.
    });
    expect(obs.status).toBe("rendered");
    const errs = (obs.consoleErrors ?? []).join("\n");
    expect(errs).toMatch(/Connecting to 'https:\/\/anywhere\.invalid/);
  }, 30_000);

  it("re-derives the policy per widget: a later undeclared widget loses the grant", async () => {
    const h = makeHarness();
    const first = await h.renderWidget({
      toolCallId: "csp-2a",
      toolName: "show_widget",
      serverId: "srv",
      html: oneProbeHtml,
      cspMeta: { connect_domains: ["https://anywhere.invalid"] },
    });
    expect(first.status).toBe("rendered");
    expect((first.consoleErrors ?? []).join("\n")).not.toMatch(
      /Connecting to 'https:\/\/anywhere\.invalid/
    );

    // Same harness, same probe — but THIS widget declares nothing, so the
    // injected CSP reverts to the restrictive default and blocks the fetch.
    const second = await h.renderWidget({
      toolCallId: "csp-2b",
      toolName: "show_widget",
      serverId: "srv",
      html: oneProbeHtml,
    });
    expect(second.status).toBe("rendered");
    expect((second.consoleErrors ?? []).join("\n")).toMatch(
      /Connecting to 'https:\/\/anywhere\.invalid/
    );
  }, 45_000);
});

describe("pushBoundedDiagnostic", () => {
  it("passes short entries through unchanged", () => {
    const arr: string[] = [];
    pushBoundedDiagnostic(arr, "console error");
    expect(arr).toEqual(["console error"]);
  });

  it("truncates an over-long entry and marks it", () => {
    const arr: string[] = [];
    pushBoundedDiagnostic(arr, "x".repeat(MAX_DIAGNOSTIC_ENTRY_CHARS + 500));
    expect(arr).toHaveLength(1);
    expect(arr[0]).toHaveLength(MAX_DIAGNOSTIC_ENTRY_CHARS + 1); // + ellipsis
    expect(arr[0].endsWith("…")).toBe(true);
  });

  it("caps the count with a single sentinel and drops the rest", () => {
    const arr: string[] = [];
    for (let i = 0; i < MAX_DIAGNOSTIC_ENTRIES + 25; i++) {
      pushBoundedDiagnostic(arr, `e${i}`);
    }
    // MAX real entries + exactly one sentinel; everything past that dropped.
    expect(arr).toHaveLength(MAX_DIAGNOSTIC_ENTRIES + 1);
    expect(arr[MAX_DIAGNOSTIC_ENTRIES]).toMatch(/suppressed/);
    expect(arr.filter((e) => /suppressed/.test(e))).toHaveLength(1);
    expect(arr[0]).toBe("e0"); // earliest entries are the ones kept
  });
});

describe.skipIf(!CHROMIUM_AVAILABLE)(
  "McpAppBrowserHarness — scripted interaction steps",
  () => {
    it("keeps two Apps in separate origins and restores the first App's state", async () => {
      const h = makeHarness({ getWorkspacePresentation: () => ({ sharedWorkspace: { id: "workspace" } }) });
      const first = { toolCallId: "first", toolName: "first_form", serverId: "first-server", html: scriptedHtml, keepMounted: true };
      const second = { ...first, toolCallId: "second", toolName: "second_form", serverId: "second-server" };
      expect(await h.renderWidget(first)).toMatchObject({ status: "rendered" });
      expect(await h.runScriptedStep({ toolCallId: "first", step: { kind: "type", target: { testId: "name" }, text: "Ada" } })).toMatchObject({ ok: true });
      expect(await h.renderWidget(second)).toMatchObject({ status: "rendered" });
      expect(h.getMountedWidgetId()).toBe("second");
      const page = h["page"]!;
      const frames = page.frames();
      expect(
        await page.locator("[data-host-workspace-app-panel]").boundingBox(),
      ).toMatchObject({ x: 0, width: DEFAULT_VIEWPORT.width });
      const origins = frames.map((frame) => new URL(frame.url()).origin);
      expect(origins).toHaveLength(3);
      expect(new Set(origins).size).toBe(3);
      await expect(frames[1].evaluate(() => window.parent.document.body.textContent)).rejects.toThrow(/cross-origin/);
      await page.getByRole("tab", { name: "first_form" }).click();
      await expect.poll(() => h.getMountedWidgetId()).toBe("first");
      expect(await h.runScriptedStep({
        toolCallId: "first",
        step: { kind: "assert", assertion: { type: "inputValue", target: { testId: "name" }, equals: "Ada" } },
      })).toMatchObject({ ok: true });
      expect(h.getMountedWidgetId()).toBe("first");
      await page.getByRole("button", { name: "Close first_form" }).click();
      await expect.poll(() => h.getMountedWidgetId()).toBe("second");
      expect(h.isWidgetMounted("first")).toBe(false);
    }, 20_000);

    it("keeps a launcher failure visible while an App takes over the empty transcript", async () => {
      const h = makeHarness({
        getWorkspacePresentation: () => ({
          sharedWorkspace: { id: "workspace" },
          messages: [{ role: "assistant", text: " ".repeat(8192) + "hidden text" }],
          appCatalog: {
            servers: [{ serverId: "offline", name: "Offline", failed: true, entries: [] }],
          },
        }),
        onWorkspaceIntent: vi.fn().mockRejectedValue(new Error("Offline")),
      });
      expect(await h.renderWidget({
        toolCallId: "app", toolName: "Shipping form", serverId: "shipping", html: scriptedHtml, keepMounted: true,
      })).toMatchObject({ status: "rendered" });
      const page = h["page"]!;
      expect(await page.locator(".run-transcript").isVisible()).toBe(false);
      await page.getByRole("button", { name: /^Retry/ }).first().click();
      const status = page.locator(".run-app-panel").getByRole("status");
      await status.waitFor({ state: "visible" });
      expect(await status.textContent()).toBe("Couldn’t reload Apps.");
    }, 20_000);

    it("refuses a saved approval on the model's page and leaves its App as it was", async () => {
      const h = makeHarness({ getWorkspacePresentation: () => ({ sharedWorkspace: { id: "workspace" } }) });
      expect(await h.renderWidget({
        toolCallId: "app", toolName: "Shipping form", serverId: "shipping", html: scriptedHtml, keepMounted: true,
      })).toMatchObject({ status: "rendered" });
      const page = h["page"]!;
      const frame = page.frames()[1];
      const input = frame.getByTestId("name");
      await input.fill("Lima");
      await expect(h.performClientAction({
        control: { kind: "approval", requestId: "different-request", toolName: "Save quote", input: {} },
        expected: false,
      })).rejects.toThrow("Client decisions require an isolated page.");
      expect(await page.getByRole("region", { name: "Pending client action" }).count()).toBe(0);
      expect(await page.evaluate(() => "__mcpjamClientControls" in globalThis)).toBe(false);
      expect(page.frames()[1]).toBe(frame);
      expect(await input.inputValue()).toBe("Lima");
      expect(await page.getByRole("tab", { name: "Shipping form" }).isVisible()).toBe(true);
      expect(h.calls).toHaveLength(0);
    }, 20_000);

    it("types by testId, clicks by role+name, and asserts widget state", async () => {
      const h = makeHarness();
      const render = await h.renderWidget({
        toolCallId: "tc-scripted",
        toolName: "show_form",
        serverId: "forms",
        html: scriptedHtml,
        keepMounted: true,
      });
      expect(render.status).toBe("rendered");

      // type into the input (selector inside the widget iframe)
      const typed = await h.runScriptedStep({
        toolCallId: "tc-scripted",
        step: { kind: "type", target: { testId: "name" }, text: "Ada" },
      });
      expect(typed.ok).toBe(true);

      // assert the input value round-tripped
      const valOk = await h.runScriptedStep({
        toolCallId: "tc-scripted",
        step: {
          kind: "assert",
          assertion: { type: "inputValue", target: { testId: "name" }, equals: "Ada" },
        },
      });
      expect(valOk.ok).toBe(true);

      // click the Save button by ARIA role + accessible name
      const clicked = await h.runScriptedStep({
        toolCallId: "tc-scripted",
        step: { kind: "click", target: { role: { role: "button", name: "Save" } } },
      });
      expect(clicked.ok).toBe(true);
      // the click triggered a widget→host tool call
      expect(clicked.widgetToolCalls.map((c) => c.name)).toContain("persist");

      // text revealed by the click is now visible
      const textOk = await h.runScriptedStep({
        toolCallId: "tc-scripted",
        step: { kind: "assert", assertion: { type: "textVisible", text: "Saved!" } },
      });
      expect(textOk.ok).toBe(true);

      // widgetToolCalled checks the ACCUMULATED calls (the assert step itself
      // triggers none) — pass the earlier click's calls as prior.
      const calledOk = await h.runScriptedStep({
        toolCallId: "tc-scripted",
        step: { kind: "assert", assertion: { type: "widgetToolCalled", toolName: "persist" } },
        priorWidgetToolCalls: clicked.widgetToolCalls,
      });
      expect(calledOk.ok).toBe(true);
    }, 30_000);

    it("replays a compiled persona click after a layout shift and catches a changed result", async () => {
      const fixtureCase = compileRecordedAppCase({
        id: "case_test",
        title: "Save form",
        openingCall: { toolCallId: "recorded-call", serverName: "Forms", toolName: "show_form", arguments: {} },
        actions: [{
          toolCallId: "recorded-call",
          stepIndex: 0,
          action: "left_click",
          actor: "persona",
          ok: true,
          target: { role: "button", name: "Save" },
        }],
        assertions: [{ kind: "textVisible", toolName: "show_form", text: "Saved!" }],
      });
      const [opening, click, check] = fixtureCase.steps;
      if (opening?.kind !== "toolCall" || click?.kind !== "interact" ||
          check?.kind !== "assert" || !("kind" in check.assertion)) {
        throw new Error("Expected an opening call, click, and widget assertion");
      }

      const layouts = [
        scriptedHtml,
        scriptedHtml.replace("padding:10px;margin:20px", "padding:10px;margin:120px"),
        scriptedHtml.replace("Saved!", "Failed to save"),
      ];
      const h = makeHarness();
      for (const [index, html] of layouts.entries()) {
        const toolCallId = `replay-${index}`;
        const render = await h.renderWidget({
          toolCallId, toolName: opening.toolName, serverId: "forms", html, keepMounted: true,
        });
        expect(render.status).toBe("rendered");
        expect(await h.runScriptedStep({
          toolCallId, step: interactActionToScriptedStep(click.action),
        })).toMatchObject({ ok: true });
        expect(await h.runScriptedStep({
          toolCallId, step: { kind: "assert", assertion: widgetAssertionToStepAssertion(check.assertion) },
        })).toMatchObject({ ok: index < 2 });
      }
    }, 45_000);

    it("replays scoped host controls to leave and reopen the same app", async () => {
      const h = makeHarness();
      const toolCallId = "host-app";
      const render = await h.renderWidget({
        toolCallId, toolName: "show_form", serverId: "forms", html: scriptedHtml, keepMounted: true,
      });
      expect(render.status).toBe("rendered");
      expect(await h.visibleHostAppControl()).toBe("Back to chat");

      const hostTarget = (name: string) => ({
        scope: "host" as const, role: { role: "button", name, exact: true },
      });
      expect(await h.runScriptedStep({
        toolCallId, step: { kind: "click", target: hostTarget("Back to chat") },
      })).toMatchObject({ ok: true });
      expect(await h.runScriptedStep({
        toolCallId,
        step: { kind: "assert", assertion: { type: "elementVisible", target: hostTarget("Show app") } },
      })).toMatchObject({ ok: true });
      expect(await h.runScriptedStep({
        toolCallId, step: { kind: "click", target: hostTarget("Show app") },
      })).toMatchObject({ ok: true });
      expect(await h.runScriptedStep({
        toolCallId,
        step: { kind: "assert", assertion: { type: "elementVisible", target: { role: { role: "button", name: "Save", exact: true } } } },
      })).toMatchObject({ ok: true });
    }, 30_000);

    it("fails an assertion on a missing element with a reason", async () => {
      const h = makeHarness();
      await h.renderWidget({
        toolCallId: "tc-scripted-2",
        toolName: "show_form",
        serverId: "forms",
        html: scriptedHtml,
        keepMounted: true,
      });
      const result = await h.runScriptedStep({
        toolCallId: "tc-scripted-2",
        step: {
          kind: "assert",
          assertion: { type: "elementVisible", target: { testId: "does-not-exist" } },
        },
      });
      expect(result.ok).toBe(false);
      expect(result.reason).toBeTruthy();
    }, 30_000);

    it("returns no_rendered_widget for an unmounted tool call", async () => {
      const h = makeHarness();
      const result = await h.runScriptedStep({
        toolCallId: "nope",
        step: { kind: "wait", ms: 10 },
      });
      expect(result.ok).toBe(false);
      expect(result.note).toBe("no_rendered_widget");
    });

    it("captures a ui/message follow-up emitted by a clicked widget", async () => {
      const h = makeHarness();
      const render = await h.renderWidget({
        toolCallId: "tc-followup",
        toolName: "show_store",
        serverId: "store",
        html: followupHtml,
        keepMounted: true,
      });
      expect(render.status).toBe("rendered");

      const clicked = await h.runScriptedStep({
        toolCallId: "tc-followup",
        step: { kind: "click", target: { role: { role: "button", name: "Show cart" } } },
      });
      expect(clicked.ok).toBe(true);
      // The widget's `ui/message` is captured (not silently dropped) so the
      // runner can drive it as a new model turn.
      expect(clicked.followUps).toContain("Show my cart");
    }, 30_000);

    it("admits a real registered WebMCP ui/message once", async () => {
      const admitted: string[] = [];
      const h = makeHarness({
        enableViewTools: true,
        onFollowUp: (text) => { admitted.push(text); },
      });
      const render = await h.renderWidget({
        toolCallId: "tc-webmcp-followup",
        toolName: "show_store",
        serverId: "store",
        html: followupHtml,
        keepMounted: true,
      });
      expect(render.status).toBe("rendered");

      const view = await h.viewTools.list();
      expect(view?.tools.map((tool) => tool.name)).toContain("send_followup");
      await h.viewTools.call(view!.viewId, "send_followup", {});

      expect(admitted).toHaveLength(1);
      expect(/^[0-9a-f]{48}$/.test(admitted[0]!)).toBe(true);
      expect(h.viewTools.drainRecords()[0]?.followUps).toEqual(admitted);
    }, 30_000);

    it("returns on abort while a held receipt is pending and does not admit it later", async () => {
      let releaseReceipt!: () => void;
      let resolveReceiptStarted!: () => void;
      let resolveReceiptFinished!: () => void;
      const held = new Promise<void>((resolve) => { releaseReceipt = resolve; });
      const started = new Promise<void>((resolve) => { resolveReceiptStarted = resolve; });
      const finished = new Promise<void>((resolve) => { resolveReceiptFinished = resolve; });
      const controller = new AbortController();
      const admitted: string[] = [];
      const h = makeHarness({
        hostCapabilities: { message: {} },
        onFollowUp: async (text, signal) => {
          resolveReceiptStarted();
          await held;
          if (!signal?.aborted) admitted.push(text);
          resolveReceiptFinished();
        },
      });
      const render = await h.renderWidget({
        toolCallId: "tc-aborted-followup",
        toolName: "show_store",
        serverId: "store",
        html: followupHtml,
        keepMounted: true,
      });
      expect(render.status).toBe("rendered");

      const action = h.runScriptedStep({
        toolCallId: "tc-aborted-followup",
        signal: controller.signal,
        step: { kind: "click", target: { role: { role: "button", name: "Show cart" } } },
      });
      await started;
      const wait = h.waitForFollowUpReceipts(controller.signal);
      controller.abort(new Error("deadline exceeded"));
      await expect(wait).resolves.toBe(false);
      const result = await action;

      releaseReceipt();
      await finished;
      await expect(h.waitForFollowUpReceipts()).resolves.toBe(true);
      expect(result.followUps).toEqual([]);
      expect(admitted).toEqual([]);
      const laterAction = await h.runScriptedStep({
        toolCallId: "tc-aborted-followup",
        step: { kind: "click", target: { role: { role: "button", name: "Show cart" } } },
      });
      expect(laterAction.followUps).toEqual([]);
      expect(admitted).toEqual([]);
      await h.dispose();
    }, 30_000);
  }
);

describe.skipIf(!CHROMIUM_AVAILABLE)(
  "unattended workspace presentation ownership",
  () => {
    it("uses Playground styling and branding while keeping transcript Apps static", async () => {
      const h = makeHarness({ getWorkspacePresentation: () => ({ hostStyle: "chatgpt", theme: "light", messages: [ { role: "user", text: "Disposable request" }, { role: "app" } ] }) });
      const html = guestHtml(await bundleGuest(`import { App } from "@modelcontextprotocol/ext-apps"; const app = new App({name:"style",version:"1"}); (async()=>{await app.connect();document.body.textContent=app.getHostContext().theme;document.body.dataset.host=app.getHostVersion().name;})();`));
      const result = await h.renderWidget({toolCallId:"style",toolName:"open",serverId:"s1",html,keepMounted:true});
      expect(result.status).toBe("rendered");
      const page = (h as unknown as {page: import("playwright").Page}).page;
      expect(await page.locator(".run-host-shell").getAttribute("data-host-style")).toBe("chatgpt");
      expect(await page.locator(".scenario-host-user-bubble").evaluate((node)=>getComputedStyle(node).borderRadius)).toBe("24px");
      expect(await page.locator('[data-testid="chat-input-composer"]').evaluate((node)=>getComputedStyle(node).borderRadius)).toBe("28px");
      expect(await page.locator(".run-transcript iframe").count()).toBe(0);
      expect(await page.locator(".run-transcript [data-widget-placeholder]").count()).toBeGreaterThan(0);
      expect(await page.frameLocator(".run-app-content iframe").locator("body").getAttribute("data-host")).toBe("ChatGPT");
      await page.evaluate(() => (window as any).__mcpjamHarness.updatePresentation({ hostStyle: "chatgpt", theme: "dark", messages: [{role:"user",text:"Still inert"}] }));
      expect(await page.locator('[data-testid="chat-input-composer"]').getAttribute("class")).toContain("bg-[#303030]");
      await expect.poll(() => page.locator('[data-testid="chat-input-composer"]').evaluate((node)=>getComputedStyle(node).backgroundColor)).toBe("rgb(48, 48, 48)");
      expect(h.calls).toHaveLength(0);
    }, 30_000);

    it("updates transcript, theme and geometry without remounting or calling the App again", async () => {
      const h = makeHarness({
        getWorkspacePresentation: () => ({
          theme: "light",
          messages: [
            { role: "user", text: "Disposable request" },
            { role: "app" },
          ],
        }),
      });
      const html = guestHtml(
        await bundleGuest(`
      import { App } from "@modelcontextprotocol/ext-apps";
      const app = new App({name:"load-effect",version:"1"});
      app.onhostcontextchanged = context => { document.body.dataset.theme = context.theme; };
      (async()=>{await app.connect();document.body.dataset.theme=app.getHostContext().theme;await app.callServerTool({name:"once",arguments:{}});document.body.textContent="App ready";})();
    `),
      );
      const observation = await h.renderWidget({
        toolCallId: "load-once",
        toolName: "open",
        serverId: "s1",
        html,
        keepMounted: true,
      });
      expect(observation.status).toBe("rendered");
      expect(h.calls).toHaveLength(1);
      const replay = await h.renderWidget({
        toolCallId: "load-once",
        toolName: "open",
        serverId: "s1",
        html,
        keepMounted: true,
      });
      expect(replay.status).toBe("rendered");
      expect(h.calls).toHaveLength(1);
      const changed = await h.renderWidget({
        toolCallId: "load-once",
        toolName: "open",
        serverId: "s1",
        html: html + "changed",
        keepMounted: true,
      });
      expect(changed.status).toBe("mount_failed");
      expect(h.calls).toHaveLength(1);
      const page = (h as unknown as { page: import("playwright").Page }).page;
      expect(
        await page.frameLocator(".run-app-content iframe").locator("body").getAttribute("data-theme"),
      ).toBe("light");
      await expect(
        page.locator(".run-transcript").textContent(),
      ).resolves.toContain("Disposable request");
      const panel = page.locator("[data-host-workspace-app-panel]");
      expect(await panel.boundingBox()).toMatchObject({ x: 640, width: 640 });
      expect(await page.locator(".run-transcript").isVisible()).toBe(true);
      await page.evaluate(() => {
        const frame = document.querySelector(".run-app-content iframe");
        (window as any).__originalWorkspaceFrame = frame;
        (window as any).__mcpjamHarness.updatePresentation({
          theme: "dark",
          messages: [
            { role: "assistant", text: "<script>inert</script>" },
            { role: "app" },
            { role: "app" },
          ],
        });
      });
      await page.setViewportSize({ width: 600, height: 800 });
      await page.setViewportSize({ width: 1280, height: 840 });
      expect(
        await page.evaluate(
          () =>
            document.querySelector(".run-app-content iframe") ===
            (window as any).__originalWorkspaceFrame,
        ),
      ).toBe(true);
      expect(await page.locator(".run-transcript script").count()).toBe(0);
      expect(
        await page.locator(".run-transcript [data-widget-placeholder]").count(),
      ).toBe(3);
      expect(
        await page.locator("#mcpjam-widget-root").getAttribute("class"),
      ).toContain("dark");
      await vi.waitFor(async () => {
        expect(
          await page.frameLocator(".run-app-content iframe").locator("body").getAttribute("data-theme"),
        ).toBe("dark");
      });
      expect(await page.getByRole("textbox", { name: "Message" }).isDisabled()).toBe(true);
      expect(h.calls).toHaveLength(1);
    }, 30000);
  },
);

describe.skipIf(!CHROMIUM_AVAILABLE)("run-owned App context and host styling", () => {
  it("acknowledges actual context bytes and notifies the guest with a real update ID", async () => {
    const js = await bundleGuest(`
      import { App } from "@modelcontextprotocol/ext-apps";
      const app = new App({ name: "context-fixture", version: "1" });
      app.onhostcontextchanged = (ctx) => {
        document.body.textContent = ctx["openai/modelContext"]?.updateId ? "View attached" : "No view attached";
      };
      (async () => {
        await app.connect();
        const out = await app.updateModelContext({ content: [{ type: "text", text: "Selected bolt" }] });
        if (!out._meta?.["openai/modelContext"]?.updateId) throw new Error("missing receipt");
      })();
    `);
    const h = makeHarness({ getWorkspacePresentation: () => ({ theme: "dark", hostStyle: "chatgpt", messages: [{ role: "app" }] }) });
    const result = await h.renderWidget({ toolCallId: "context-owner", toolName: "fixture", serverId: "s", html: guestHtml(js), keepMounted: true });
    expect(result.status).toBe("rendered");
    const page = (h as any).page;
    await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.body.textContent === "View attached");
    expect(h.getModelContexts()[0].content).toEqual([{ type: "text", text: "Selected bolt" }]);
    expect(await page.locator(".scenario-host-shell").getAttribute("data-host-style")).toBe("chatgpt");
    expect(await page.locator("[data-widget-placeholder]").count()).toBeGreaterThan(0);
    await h.dispose();
    expect(h.getModelContexts()).toEqual([]);
  }, 30000);
});
