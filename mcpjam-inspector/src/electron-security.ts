import type { IpcMain, Session, WebContents, WebFrameMain } from "electron";

export const OAUTH_POPUP_PARTITION = "mcpjam-oauth-popup";
export const OAUTH_POPUP_AUTH_CHANNEL = "oauth:authorize-popup";
export const OAUTH_POPUP_FRAME_PREFIX = "oauth_authorization_";
export const OAUTH_POPUP_GRANT_TTL_MS = 10_000;
const MAX_PENDING_OAUTH_POPUP_GRANTS = 32;
const MAX_OAUTH_FRAME_NAME_LENGTH = 128;

export function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeSafeExternalUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function isTrustedRendererOrigin(
  urlOrOrigin: string | null | undefined,
  rendererBaseUrl: string | null | undefined,
): boolean {
  if (!urlOrOrigin || !rendererBaseUrl) {
    return false;
  }
  try {
    const candidate = new URL(urlOrOrigin);
    const renderer = new URL(rendererBaseUrl);
    if (
      (candidate.protocol !== "http:" && candidate.protocol !== "https:") ||
      (renderer.protocol !== "http:" && renderer.protocol !== "https:")
    ) {
      return false;
    }
    if (candidate.origin === "null" || renderer.origin === "null") {
      return false;
    }
    return candidate.origin === renderer.origin;
  } catch {
    return false;
  }
}

export function isValidOAuthPopupFrameName(frameName: unknown): frameName is string {
  return (
    typeof frameName === "string" &&
    frameName.startsWith(OAUTH_POPUP_FRAME_PREFIX) &&
    frameName.length > OAUTH_POPUP_FRAME_PREFIX.length &&
    frameName.length <= MAX_OAUTH_FRAME_NAME_LENGTH &&
    !/[\r\n\u0000]/.test(frameName)
  );
}

interface PendingOAuthPopupGrant {
  frameName: string;
  url: string;
  expiresAt: number;
}

/**
 * One-time, short-lived grants tying an `oauth_authorization_*` popup request
 * to an explicit IPC call from the trusted top-level renderer frame.
 */
export class OAuthPopupAuthorizationStore {
  private readonly grants: PendingOAuthPopupGrant[] = [];
  private readonly ttlMs: number;
  private readonly maxGrants: number;

  constructor(
    ttlMs = OAUTH_POPUP_GRANT_TTL_MS,
    maxGrants = MAX_PENDING_OAUTH_POPUP_GRANTS,
  ) {
    this.ttlMs = ttlMs;
    this.maxGrants = maxGrants;
  }

  private prune(now: number): void {
    for (let i = this.grants.length - 1; i >= 0; i -= 1) {
      if (this.grants[i].expiresAt <= now) {
        this.grants.splice(i, 1);
      }
    }
  }

  authorize(
    frameName: unknown,
    url: unknown,
    now = Date.now(),
  ): boolean {
    this.prune(now);
    if (!isValidOAuthPopupFrameName(frameName) || typeof url !== "string") {
      return false;
    }
    const normalizedUrl = normalizeSafeExternalUrl(url);
    if (!normalizedUrl) {
      return false;
    }
    while (this.grants.length >= this.maxGrants) {
      this.grants.shift();
    }
    this.grants.push({
      frameName,
      url: normalizedUrl,
      expiresAt: now + this.ttlMs,
    });
    return true;
  }

  consume(frameName: string, url: string, now = Date.now()): boolean {
    this.prune(now);
    if (!isValidOAuthPopupFrameName(frameName)) {
      return false;
    }
    const normalizedUrl = normalizeSafeExternalUrl(url);
    if (!normalizedUrl) {
      return false;
    }
    const idx = this.grants.findIndex(
      (grant) => grant.frameName === frameName && grant.url === normalizedUrl,
    );
    if (idx === -1) {
      return false;
    }
    this.grants.splice(idx, 1);
    return true;
  }

  clear(): void {
    this.grants.length = 0;
  }

  get size(): number {
    return this.grants.length;
  }
}

export interface MainFrameSenderCheck {
  senderWebContentsId: number;
  senderFrame: Pick<WebFrameMain, "url" | "parent" | "routingId"> | null | undefined;
  mainWindowContentsId: number | null;
  mainWindowMainFrame: Pick<WebFrameMain, "routingId"> | null | undefined;
  rendererBaseUrl: string | null;
}

/**
 * Only the top-level main frame of `mainWindow` loaded on the app's own origin
 * may authorize OAuth popups or call privileged external-open IPC.
 */
export function isTrustedMainFrameSender(input: MainFrameSenderCheck): boolean {
  if (
    input.mainWindowContentsId === null ||
    input.senderWebContentsId !== input.mainWindowContentsId
  ) {
    return false;
  }
  if (!input.senderFrame || !input.mainWindowMainFrame) {
    return false;
  }
  if (input.senderFrame.parent !== null) {
    return false;
  }
  if (input.senderFrame.routingId !== input.mainWindowMainFrame.routingId) {
    return false;
  }
  return isTrustedRendererOrigin(input.senderFrame.url, input.rendererBaseUrl);
}

export interface PermissionRequestEvaluation {
  webContentsId: number | null;
  mainWindowContentsId: number | null;
  permission: string;
  requestingUrl: string | null | undefined;
  isMainFrame: boolean | undefined;
  mediaTypes?: ReadonlyArray<string>;
  rendererBaseUrl: string | null;
}

/**
 * Fail-closed permission request policy for `session.defaultSession`.
 *
 * Only the app's own top-level frame may use microphone audio (voice input)
 * and clipboard writes (copy buttons). Camera, screen capture, clipboard read,
 * all subframe/widget requests, and all non-main windows (including OAuth
 * popups) are unconditionally denied.
 */
export function evaluateDefaultSessionPermissionRequest(
  input: PermissionRequestEvaluation,
): boolean {
  if (
    input.mainWindowContentsId === null ||
    input.webContentsId === null ||
    input.webContentsId !== input.mainWindowContentsId
  ) {
    return false;
  }
  if (input.isMainFrame !== true) {
    return false;
  }
  if (!isTrustedRendererOrigin(input.requestingUrl, input.rendererBaseUrl)) {
    return false;
  }
  if (input.permission === "clipboard-sanitized-write") {
    return true;
  }
  if (input.permission === "media") {
    return (
      Array.isArray(input.mediaTypes) &&
      input.mediaTypes.length > 0 &&
      input.mediaTypes.every((type) => type === "audio")
    );
  }
  return false;
}

export interface PermissionCheckEvaluation {
  webContentsId: number | null;
  mainWindowContentsId: number | null;
  permission: string;
  requestingOrigin: string | null | undefined;
  isMainFrame: boolean | undefined;
  mediaType?: string;
  rendererBaseUrl: string | null;
}

/**
 * Fail-closed permission check policy for `session.defaultSession`.
 * Mirrors {@link evaluateDefaultSessionPermissionRequest} so `navigator.permissions`
 * queries cannot observe phantom grants.
 */
export function evaluateDefaultSessionPermissionCheck(
  input: PermissionCheckEvaluation,
): boolean {
  if (
    input.mainWindowContentsId === null ||
    input.webContentsId === null ||
    input.webContentsId !== input.mainWindowContentsId
  ) {
    return false;
  }
  if (input.isMainFrame !== true) {
    return false;
  }
  if (!isTrustedRendererOrigin(input.requestingOrigin, input.rendererBaseUrl)) {
    return false;
  }
  if (input.permission === "clipboard-sanitized-write") {
    return true;
  }
  if (input.permission === "media") {
    return input.mediaType === "audio";
  }
  return false;
}

export type WindowOpenDecision =
  | { kind: "allow-oauth-popup"; url: string }
  | { kind: "open-external"; url: string }
  | { kind: "deny"; reason: "untrusted_oauth_popup" | "unsafe_url" };

export interface WindowOpenEvaluation {
  contentsId: number;
  mainWindowContentsId: number | null;
  url: string;
  frameName: string;
  consumeOAuthGrant: (frameName: string, url: string) => boolean;
}

export function evaluateWindowOpen(
  input: WindowOpenEvaluation,
): WindowOpenDecision {
  const normalizedUrl = normalizeSafeExternalUrl(input.url);

  if (input.frameName.startsWith(OAUTH_POPUP_FRAME_PREFIX)) {
    if (
      input.mainWindowContentsId !== null &&
      input.contentsId === input.mainWindowContentsId &&
      normalizedUrl !== null &&
      input.consumeOAuthGrant(input.frameName, normalizedUrl)
    ) {
      return { kind: "allow-oauth-popup", url: normalizedUrl };
    }
    return { kind: "deny", reason: "untrusted_oauth_popup" };
  }

  if (normalizedUrl !== null) {
    return { kind: "open-external", url: normalizedUrl };
  }

  return { kind: "deny", reason: "unsafe_url" };
}

type LockdownTargetSession = Pick<
  Session,
  | "setPermissionRequestHandler"
  | "setPermissionCheckHandler"
  | "setDisplayMediaRequestHandler"
> &
  Partial<Pick<Session, "setDevicePermissionHandler">>;

export interface DefaultSessionPolicyContext {
  getMainWindowContents: () => Pick<WebContents, "id"> | null;
  getRendererBaseUrl: () => string | null;
}

/**
 * Lock down `session.defaultSession` so only the trusted main window top-level
 * renderer origin can request microphone audio or clipboard writes, and screen
 * capture / device permissions are unconditionally denied.
 */
export function lockDownDefaultSession(
  targetSession: LockdownTargetSession,
  context: DefaultSessionPolicyContext,
): void {
  targetSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      const mainContents = context.getMainWindowContents();
      const allowed = evaluateDefaultSessionPermissionRequest({
        webContentsId: webContents?.id ?? null,
        mainWindowContentsId: mainContents?.id ?? null,
        permission,
        requestingUrl: details?.requestingUrl,
        isMainFrame: details?.isMainFrame,
        mediaTypes: details?.mediaTypes,
        rendererBaseUrl: context.getRendererBaseUrl(),
      });
      callback(allowed);
    },
  );

  targetSession.setPermissionCheckHandler(
    (webContents, permission, requestingOrigin, details) => {
      const mainContents = context.getMainWindowContents();
      return evaluateDefaultSessionPermissionCheck({
        webContentsId: webContents?.id ?? null,
        mainWindowContentsId: mainContents?.id ?? null,
        permission,
        requestingOrigin,
        isMainFrame: details?.isMainFrame,
        mediaType: details?.mediaType,
        rendererBaseUrl: context.getRendererBaseUrl(),
      });
    },
  );

  targetSession.setDisplayMediaRequestHandler((_request, callback) => {
    callback({});
  });

  targetSession.setDevicePermissionHandler?.(() => false);
}

/**
 * Deny every permission (media, camera, screen capture, clipboard, devices,
 * etc.) on an isolated partition such as WebMCP or OAuth fallback windows.
 */
export function lockDownDenyAllSession(
  targetSession: LockdownTargetSession,
): void {
  targetSession.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  targetSession.setPermissionCheckHandler(() => false);
  targetSession.setDisplayMediaRequestHandler((_request, callback) => {
    callback({});
  });
  targetSession.setDevicePermissionHandler?.(() => false);
}

export function registerOAuthPopupAuthHandler(
  ipc: Pick<IpcMain, "on">,
  store: OAuthPopupAuthorizationStore,
  context: {
    getMainWindowContents: () =>
      | { id: number; mainFrame: Pick<WebFrameMain, "routingId"> }
      | null;
    getRendererBaseUrl: () => string | null;
    onRejected?: () => void;
  },
): void {
  ipc.on(OAUTH_POPUP_AUTH_CHANNEL, (event, payload: unknown) => {
    const mainContents = context.getMainWindowContents();
    if (
      !isTrustedMainFrameSender({
        senderWebContentsId: event.sender.id,
        senderFrame: event.senderFrame,
        mainWindowContentsId: mainContents?.id ?? null,
        mainWindowMainFrame: mainContents?.mainFrame ?? null,
        rendererBaseUrl: context.getRendererBaseUrl(),
      })
    ) {
      context.onRejected?.();
      event.returnValue = false;
      return;
    }
    const request =
      payload && typeof payload === "object"
        ? (payload as { frameName?: unknown; url?: unknown })
        : null;
    event.returnValue = request
      ? store.authorize(request.frameName, request.url)
      : false;
  });
}
