import { describe, expect, it, vi } from "vitest";
import {
  OAUTH_POPUP_AUTH_CHANNEL,
  OAUTH_POPUP_FRAME_PREFIX,
  OAUTH_POPUP_PARTITION,
  OAuthPopupAuthorizationStore,
  evaluateDefaultSessionPermissionCheck,
  evaluateDefaultSessionPermissionRequest,
  evaluateWindowOpen,
  isSafeExternalUrl,
  isTrustedMainFrameSender,
  isTrustedRendererOrigin,
  isValidOAuthPopupFrameName,
  lockDownDefaultSession,
  lockDownDenyAllSession,
  registerOAuthPopupAuthHandler,
} from "../electron-security";

/** Deterministic Mulberry32 PRNG for reproducible property-based testing. */
function createRng(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T,>(items: readonly T[]): T =>
    items[Math.floor(next() * items.length)];
  const int = (min: number, max: number) =>
    min + Math.floor(next() * (max - min + 1));
  const bool = () => next() < 0.5;
  return { next, pick, int, bool };
}

const RENDERER_BASE = "http://127.0.0.1:6274";

describe("Electron session permissions & popup policy", () => {
  describe("ungranted popup and external permission denial", () => {
    it("blocks ungranted window.open calls using the oauth_authorization_ prefix", () => {
      const store = new OAuthPopupAuthorizationStore();
      const decision = evaluateWindowOpen({
        contentsId: 1,
        mainWindowContentsId: 1,
        url: "https://external.example/page",
        frameName: "oauth_authorization_anything",
        consumeOAuthGrant: (frameName, url) => store.consume(frameName, url),
      });

      expect(decision).toEqual({
        kind: "deny",
        reason: "untrusted_oauth_popup",
      });
    });

    it("denies microphone, camera, screen capture, and clipboard on an external popup window", () => {
      let requestHandler:
        | ((
            webContents: { id: number } | null,
            permission: string,
            callback: (granted: boolean) => void,
            details?: {
              requestingUrl?: string;
              isMainFrame?: boolean;
              mediaTypes?: string[];
            },
          ) => void)
        | undefined;
      let checkHandler:
        | ((
            webContents: { id: number } | null,
            permission: string,
            requestingOrigin: string,
            details?: { isMainFrame?: boolean; mediaType?: string },
          ) => boolean)
        | undefined;
      let displayMediaHandler:
        | ((request: unknown, callback: (streams: Record<string, unknown>) => void) => void)
        | undefined;
      let deviceHandler: (() => boolean) | undefined;

      const fakeDefaultSession = {
        setPermissionRequestHandler: (fn: typeof requestHandler) => {
          requestHandler = fn;
        },
        setPermissionCheckHandler: (fn: typeof checkHandler) => {
          checkHandler = fn;
        },
        setDisplayMediaRequestHandler: (fn: typeof displayMediaHandler) => {
          displayMediaHandler = fn;
        },
        setDevicePermissionHandler: (fn: typeof deviceHandler) => {
          deviceHandler = fn;
        },
      };

      lockDownDefaultSession(
        fakeDefaultSession as unknown as Parameters<typeof lockDownDefaultSession>[0],
        {
          getMainWindowContents: () => ({ id: 1 }),
          getRendererBaseUrl: () => RENDERER_BASE,
        },
      );

      // Non-main popup window (contentsId = 2 !== mainWindow 1) on external origin
      const popupContents = { id: 2 };
      const externalUrl = "https://external.example/page";
      const externalOrigin = "https://external.example";

      const dangerousRequests: Array<{
        permission: string;
        mediaTypes?: string[];
        mediaType?: string;
      }> = [
        { permission: "media", mediaTypes: ["audio"], mediaType: "audio" },
        { permission: "media", mediaTypes: ["video"], mediaType: "video" },
        { permission: "media", mediaTypes: ["audio", "video"], mediaType: "video" },
        { permission: "display-capture" },
        { permission: "clipboard-read" },
        { permission: "clipboard-sanitized-write" },
        { permission: "geolocation" },
        { permission: "notifications" },
        { permission: "hid" },
        { permission: "usb" },
      ];

      for (const req of dangerousRequests) {
        const cb = vi.fn();
        requestHandler!(popupContents, req.permission, cb, {
          requestingUrl: externalUrl,
          isMainFrame: true,
          mediaTypes: req.mediaTypes,
        });
        expect(cb).toHaveBeenCalledWith(false);

        expect(
          checkHandler!(popupContents, req.permission, externalOrigin, {
            isMainFrame: true,
            mediaType: req.mediaType,
          }),
        ).toBe(false);
      }

      // Even if a widget runs inside mainWindow (contentsId = 1) on the SAME local
      // origin (127.0.0.1:6274), it is a subframe (isMainFrame = false) -> DENIED.
      for (const req of dangerousRequests) {
        const cb = vi.fn();
        requestHandler!({ id: 1 }, req.permission, cb, {
          requestingUrl: `${RENDERER_BASE}/api/apps/mcp-apps/sandbox-proxy`,
          isMainFrame: false,
          mediaTypes: req.mediaTypes,
        });
        expect(cb).toHaveBeenCalledWith(false);

        expect(
          checkHandler!({ id: 1 }, req.permission, RENDERER_BASE, {
            isMainFrame: false,
            mediaType: req.mediaType,
          }),
        ).toBe(false);
      }

      // Screen capture is ALWAYS denied even for mainWindow top-level frame.
      const displayCb = vi.fn();
      displayMediaHandler!({ frame: { url: RENDERER_BASE } }, displayCb);
      expect(displayCb).toHaveBeenCalledWith({});

      // USB/HID/Serial devices are ALWAYS denied.
      expect(deviceHandler!()).toBe(false);
    });

    it("still allows legitimate mainWindow top-level voice audio and clipboard writes", () => {
      expect(
        evaluateDefaultSessionPermissionRequest({
          webContentsId: 1,
          mainWindowContentsId: 1,
          permission: "media",
          requestingUrl: `${RENDERER_BASE}/chat`,
          isMainFrame: true,
          mediaTypes: ["audio"],
          rendererBaseUrl: RENDERER_BASE,
        }),
      ).toBe(true);

      expect(
        evaluateDefaultSessionPermissionRequest({
          webContentsId: 1,
          mainWindowContentsId: 1,
          permission: "clipboard-sanitized-write",
          requestingUrl: `${RENDERER_BASE}/tools`,
          isMainFrame: true,
          rendererBaseUrl: RENDERER_BASE,
        }),
      ).toBe(true);

      expect(
        evaluateDefaultSessionPermissionCheck({
          webContentsId: 1,
          mainWindowContentsId: 1,
          permission: "media",
          requestingOrigin: RENDERER_BASE,
          isMainFrame: true,
          mediaType: "audio",
          rendererBaseUrl: RENDERER_BASE,
        }),
      ).toBe(true);

      expect(
        evaluateDefaultSessionPermissionCheck({
          webContentsId: 1,
          mainWindowContentsId: 1,
          permission: "clipboard-sanitized-write",
          requestingOrigin: RENDERER_BASE,
          isMainFrame: true,
          rendererBaseUrl: RENDERER_BASE,
        }),
      ).toBe(true);

      // Camera, clipboard-read, and mixed audio+video are denied even on mainWindow!
      expect(
        evaluateDefaultSessionPermissionRequest({
          webContentsId: 1,
          mainWindowContentsId: 1,
          permission: "media",
          requestingUrl: RENDERER_BASE,
          isMainFrame: true,
          mediaTypes: ["video"],
          rendererBaseUrl: RENDERER_BASE,
        }),
      ).toBe(false);

      expect(
        evaluateDefaultSessionPermissionRequest({
          webContentsId: 1,
          mainWindowContentsId: 1,
          permission: "media",
          requestingUrl: RENDERER_BASE,
          isMainFrame: true,
          mediaTypes: ["audio", "video"],
          rendererBaseUrl: RENDERER_BASE,
        }),
      ).toBe(false);

      expect(
        evaluateDefaultSessionPermissionRequest({
          webContentsId: 1,
          mainWindowContentsId: 1,
          permission: "clipboard-read",
          requestingUrl: RENDERER_BASE,
          isMainFrame: true,
          rendererBaseUrl: RENDERER_BASE,
        }),
      ).toBe(false);
    });
  });

  describe("OAuth popup authorization IPC & one-time grant store", () => {
    it("allows a legitimate main-frame OAuth popup once and rejects replay or URL tampering", () => {
      const listeners = new Map<string, (event: unknown, payload: unknown) => void>();
      const store = new OAuthPopupAuthorizationStore(10_000, 32);
      const onRejected = vi.fn();

      registerOAuthPopupAuthHandler(
        {
          on: (channel: string, listener: (event: unknown, payload: unknown) => void) => {
            listeners.set(channel, listener);
            return undefined as never;
          },
        } as never,
        store,
        {
          getMainWindowContents: () => ({
            id: 7,
            mainFrame: { routingId: 100 },
          }),
          getRendererBaseUrl: () => RENDERER_BASE,
          onRejected,
        },
      );

      const handler = listeners.get(OAUTH_POPUP_AUTH_CHANNEL);
      expect(handler).toBeDefined();

      // 1. Subframe inside mainWindow (parent !== null) is rejected.
      const subframeEvent = {
        sender: { id: 7 },
        senderFrame: { url: `${RENDERER_BASE}/api/apps/mcp-apps/sandbox-proxy`, parent: {}, routingId: 101 },
        returnValue: undefined as unknown,
      };
      handler!(subframeEvent, {
        frameName: "oauth_authorization_123",
        url: "https://external.example/page",
      });
      expect(subframeEvent.returnValue).toBe(false);
      expect(store.size).toBe(0);
      expect(onRejected).toHaveBeenCalledTimes(1);

      // 2. Trusted main frame authorizes a legitimate OAuth URL.
      const mainFrameEvent = {
        sender: { id: 7 },
        senderFrame: { url: `${RENDERER_BASE}/oauth`, parent: null, routingId: 100 },
        returnValue: undefined as unknown,
      };
      handler!(mainFrameEvent, {
        frameName: "oauth_authorization_1700000000000",
        url: "https://auth.example.com/authorize?client_id=abc&state=xyz",
      });
      expect(mainFrameEvent.returnValue).toBe(true);
      expect(store.size).toBe(1);

      // 3. Mismatched URL does NOT match the grant.
      expect(
        evaluateWindowOpen({
          contentsId: 7,
          mainWindowContentsId: 7,
          url: "https://other.example/page",
          frameName: "oauth_authorization_1700000000000",
          consumeOAuthGrant: (name, url) => store.consume(name, url),
        }),
      ).toEqual({ kind: "deny", reason: "untrusted_oauth_popup" });

      // 4. Exact match from mainWindow is allowed ONCE.
      expect(
        evaluateWindowOpen({
          contentsId: 7,
          mainWindowContentsId: 7,
          url: "https://auth.example.com/authorize?client_id=abc&state=xyz",
          frameName: "oauth_authorization_1700000000000",
          consumeOAuthGrant: (name, url) => store.consume(name, url),
        }),
      ).toEqual({
        kind: "allow-oauth-popup",
        url: "https://auth.example.com/authorize?client_id=abc&state=xyz",
      });

      // 5. Replay of the same frameName + URL is immediately DENIED.
      expect(
        evaluateWindowOpen({
          contentsId: 7,
          mainWindowContentsId: 7,
          url: "https://auth.example.com/authorize?client_id=abc&state=xyz",
          frameName: "oauth_authorization_1700000000000",
          consumeOAuthGrant: (name, url) => store.consume(name, url),
        }),
      ).toEqual({ kind: "deny", reason: "untrusted_oauth_popup" });
    });

    it("denies non-HTTP(S) schemes even if an OAuth popup grant were attempted", () => {
      const store = new OAuthPopupAuthorizationStore();
      const unsafeUrls = [
        "javascript:alert(1)",
        "file:///etc/passwd",
        "data:text/html,<script>alert(1)</script>",
        "blob:http://127.0.0.1:6274/uuid",
        "about:blank",
        "chrome://settings",
        "mcpjam://oauth/callback?code=1",
        "",
        "not a url",
      ];

      for (const url of unsafeUrls) {
        expect(isSafeExternalUrl(url)).toBe(false);
        expect(store.authorize("oauth_authorization_1", url)).toBe(false);
        expect(
          evaluateWindowOpen({
            contentsId: 1,
            mainWindowContentsId: 1,
            url,
            frameName: "oauth_authorization_1",
            consumeOAuthGrant: (n, u) => store.consume(n, u),
          }),
        ).toEqual({ kind: "deny", reason: "untrusted_oauth_popup" });
        expect(
          evaluateWindowOpen({
            contentsId: 1,
            mainWindowContentsId: 1,
            url,
            frameName: "_blank",
            consumeOAuthGrant: (n, u) => store.consume(n, u),
          }),
        ).toEqual({ kind: "deny", reason: "unsafe_url" });
      }
    });

    it("locks down deny-all isolated partitions (WebMCP & OAuth fallback)", () => {
      expect(OAUTH_POPUP_PARTITION).toBe("mcpjam-oauth-popup");
      const reqCallbacks: boolean[] = [];
      let checkResult: boolean | undefined;
      let displayResult: Record<string, unknown> | undefined;
      let deviceResult: boolean | undefined;

      lockDownDenyAllSession({
        setPermissionRequestHandler: (fn) => {
          fn(null as never, "media", (allowed) => reqCallbacks.push(allowed), {} as never);
          fn(null as never, "clipboard-sanitized-write", (allowed) => reqCallbacks.push(allowed), {} as never);
        },
        setPermissionCheckHandler: (fn) => {
          checkResult = fn(null as never, "media", RENDERER_BASE, { isMainFrame: true } as never);
        },
        setDisplayMediaRequestHandler: (fn) => {
          fn({} as never, (streams) => {
            displayResult = streams as Record<string, unknown>;
          });
        },
        setDevicePermissionHandler: (fn) => {
          deviceResult = fn({} as never);
        },
      });

      expect(reqCallbacks).toEqual([false, false]);
      expect(checkResult).toBe(false);
      expect(displayResult).toEqual({});
      expect(deviceResult).toBe(false);
    });
  });

  describe("Property-based security invariants (seeded fuzzing)", () => {
    const PERMISSIONS = [
      "media",
      "clipboard-sanitized-write",
      "clipboard-read",
      "display-capture",
      "geolocation",
      "notifications",
      "midi",
      "midiSysex",
      "pointerLock",
      "fullscreen",
      "openExternal",
      "hid",
      "serial",
      "usb",
      "fileSystem",
      "window-management",
      "speaker-selection",
      "mediaKeySystem",
      "unknown",
      "",
    ] as const;

    const URLS = [
      "http://127.0.0.1:6274",
      "http://127.0.0.1:6274/chat",
      "http://127.0.0.1:6274/api/apps/mcp-apps/sandbox-proxy",
      "http://localhost:6274/",
      "http://127.0.0.1:6275/",
      "https://127.0.0.1:6274/",
      "https://external.example/page",
      "http://127.0.0.1:6274.external.example/",
      "file:///tmp/x.html",
      "javascript:alert(1)",
      "data:text/html,hi",
      "about:blank",
      "null",
      "",
      null,
      undefined,
    ] as const;

    const MEDIA_TYPE_COMBOS: ReadonlyArray<ReadonlyArray<string> | undefined> = [
      undefined,
      [],
      ["audio"],
      ["audio", "audio"],
      ["video"],
      ["audio", "video"],
      ["video", "audio"],
      ["unknown"],
      ["screen"],
    ];

    it("Property 1: defaultSession permission request strictly obeys exact allowlist across 1,000 random tuples", () => {
      const rng = createRng(0x5eede1ec);
      for (let i = 0; i < 1000; i += 1) {
        const webContentsId = rng.pick([null, 1, 2, 3, 99]);
        const mainWindowContentsId = rng.pick([null, 1, 2]);
        const permission = rng.pick(PERMISSIONS);
        const requestingUrl = rng.pick(URLS);
        const isMainFrame = rng.pick([true, false, undefined]);
        const mediaTypes = rng.pick(MEDIA_TYPE_COMBOS);
        const rendererBaseUrl = rng.pick([
          RENDERER_BASE,
          "http://localhost:5173",
          null,
        ]);

        const actual = evaluateDefaultSessionPermissionRequest({
          webContentsId,
          mainWindowContentsId,
          permission,
          requestingUrl,
          isMainFrame,
          mediaTypes,
          rendererBaseUrl,
        });

        const expected =
          mainWindowContentsId !== null &&
          webContentsId === mainWindowContentsId &&
          isMainFrame === true &&
          isTrustedRendererOrigin(requestingUrl, rendererBaseUrl) &&
          (permission === "clipboard-sanitized-write" ||
            (permission === "media" &&
              Array.isArray(mediaTypes) &&
              mediaTypes.length > 0 &&
              mediaTypes.every((t) => t === "audio")));

        expect(actual).toBe(expected);
      }
    });

    it("Property 2: defaultSession permission check NEVER grants anything permission request would deny (1,000 tuples)", () => {
      const rng = createRng(0xdeadbeef);
      const MEDIA_SINGLE = [undefined, "audio", "video", "unknown", "screen"] as const;

      for (let i = 0; i < 1000; i += 1) {
        const webContentsId = rng.pick([null, 1, 2, 3]);
        const mainWindowContentsId = rng.pick([null, 1, 2]);
        const permission = rng.pick(PERMISSIONS);
        const requestingOrigin = rng.pick(URLS);
        const isMainFrame = rng.pick([true, false, undefined]);
        const mediaType = rng.pick(MEDIA_SINGLE);
        const rendererBaseUrl = rng.pick([RENDERER_BASE, null]);

        const checkAllowed = evaluateDefaultSessionPermissionCheck({
          webContentsId,
          mainWindowContentsId,
          permission,
          requestingOrigin,
          isMainFrame,
          mediaType,
          rendererBaseUrl,
        });

        const requestAllowed = evaluateDefaultSessionPermissionRequest({
          webContentsId,
          mainWindowContentsId,
          permission,
          requestingUrl: requestingOrigin,
          isMainFrame,
          mediaTypes: mediaType ? [mediaType] : undefined,
          rendererBaseUrl,
        });

        expect(checkAllowed).toBe(requestAllowed);
      }
    });

    it("Property 3: ungranted oauth_authorization_* window.open NEVER allows popup or shell.openExternal (500 tuples)", () => {
      const rng = createRng(0xcafebabe);
      const store = new OAuthPopupAuthorizationStore();
      const suffixes = ["a", "anything", "123", "", "\nfoo", "x".repeat(200)];

      for (let i = 0; i < 500; i += 1) {
        const frameName = `${OAUTH_POPUP_FRAME_PREFIX}${rng.pick(suffixes)}`;
        const url = rng.pick(URLS) ?? "";
        const contentsId = rng.int(1, 5);
        const mainWindowContentsId = rng.pick([null, 1, 2]);

        const decision = evaluateWindowOpen({
          contentsId,
          mainWindowContentsId,
          url,
          frameName,
          consumeOAuthGrant: (n, u) => store.consume(n, u),
        });

        expect(decision).toEqual({
          kind: "deny",
          reason: "untrusted_oauth_popup",
        });
      }
    });

    it("Property 4: OAuthPopupAuthorizationStore maintains bounded capacity, expiry, and strict single-use across 500 ops", () => {
      const rng = createRng(0x1337c0de);
      const maxGrants = 8;
      const ttlMs = 5_000;
      const store = new OAuthPopupAuthorizationStore(ttlMs, maxGrants);
      let now = 1_000_000;
      const issued: Array<{ frameName: string; url: string; expiresAt: number; consumed: boolean }> = [];

      for (let step = 0; step < 500; step += 1) {
        now += rng.int(0, 2_000);
        const op = rng.int(0, 2);

        if (op === 0) {
          const frameName = rng.bool()
            ? `oauth_authorization_${step}_${rng.int(1, 999)}`
            : rng.pick(["_blank", "oauth_authorization_", "oauth_authorization_\nbad"]);
          const url = rng.bool()
            ? `https://provider-${rng.int(1, 5)}.example/auth?n=${step}`
            : rng.pick(["javascript:alert(1)", "file:///etc/hosts", "about:blank"]);
          const ok = store.authorize(frameName, url, now);
          const expectedOk = isValidOAuthPopupFrameName(frameName) && isSafeExternalUrl(url);
          expect(ok).toBe(expectedOk);
          if (ok) {
            issued.push({
              frameName,
              url: new URL(url).href,
              expiresAt: now + ttlMs,
              consumed: false,
            });
          }
        } else if (op === 1 && issued.length > 0) {
          const entry = rng.pick(issued);
          const consumed = store.consume(entry.frameName, entry.url, now);
          if (entry.consumed || now >= entry.expiresAt) {
            expect(consumed).toBe(false);
          }
          if (consumed) {
            entry.consumed = true;
            // Immediate replay must ALWAYS fail.
            expect(store.consume(entry.frameName, entry.url, now)).toBe(false);
          }
        } else {
          // Random unissued consume must ALWAYS fail.
          expect(
            store.consume(
              `oauth_authorization_unissued_${step}`,
              `https://external.example/${step}`,
              now,
            ),
          ).toBe(false);
        }

        expect(store.size).toBeLessThanOrEqual(maxGrants);
      }
    });

    it("Property 5: isTrustedMainFrameSender rejects every subframe, cross-origin, or mismatched window (500 tuples)", () => {
      const rng = createRng(0xfeedface);

      for (let i = 0; i < 500; i += 1) {
        const senderWebContentsId = rng.int(1, 4);
        const mainWindowContentsId = rng.pick([null, 1, 2]);
        const mainRoutingId = rng.int(10, 12);
        const senderRoutingId = rng.int(10, 13);
        const hasParent = rng.bool();
        const url = rng.pick(URLS);
        const rendererBaseUrl = rng.pick([RENDERER_BASE, null]);
        const missingSenderFrame = rng.next() < 0.1;

        const actual = isTrustedMainFrameSender({
          senderWebContentsId,
          senderFrame: missingSenderFrame
            ? null
            : {
                url: url ?? "",
                parent: hasParent ? ({} as never) : null,
                routingId: senderRoutingId,
              },
          mainWindowContentsId,
          mainWindowMainFrame:
            mainWindowContentsId === null ? null : { routingId: mainRoutingId },
          rendererBaseUrl,
        });

        const expected =
          mainWindowContentsId !== null &&
          !missingSenderFrame &&
          senderWebContentsId === mainWindowContentsId &&
          !hasParent &&
          senderRoutingId === mainRoutingId &&
          isTrustedRendererOrigin(url, rendererBaseUrl);

        expect(actual).toBe(expected);
      }
    });
  });
});
