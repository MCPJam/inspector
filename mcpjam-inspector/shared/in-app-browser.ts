/**
 * Google rejects OAuth from embedded WebViews (`403 disallowed_useragent`),
 * so sign-in from apps like X or LinkedIn has to happen in the system
 * browser. Browsing works fine in these WebViews; only sign-in is affected.
 */
const IN_APP_BROWSER_PATTERNS: Array<{ pattern: RegExp; name: string }> = [
  { pattern: /LinkedInApp/i, name: "LinkedIn" },
  { pattern: /FBAN|FBAV/i, name: "Facebook" },
  { pattern: /Instagram/i, name: "Instagram" },
  { pattern: /BytedanceWebview|musical_ly/i, name: "TikTok" },
  { pattern: /Twitter|TwitterAndroid/i, name: "X" },
  { pattern: /Snapchat/i, name: "Snapchat" },
  { pattern: /Pinterest/i, name: "Pinterest" },
  // Generic Android WebView marker; less specific, so it goes last.
  { pattern: /; wv\)/i, name: "this app" },
];

// Link-preview crawlers (Twitterbot, LinkedInBot, ...) share substrings with
// the in-app UAs above. `bot` is anchored at its end only: crawler names end
// in "bot" with no delimiter before it.
const BOT_OR_CRAWLER_PATTERN = /bot\b|crawler|spider|facebookexternalhit/i;

/** Returns the host app's name for an in-app browser UA, otherwise null. */
export function detectInAppBrowser(userAgent: string): string | null {
  if (!userAgent) return null;
  if (BOT_OR_CRAWLER_PATTERN.test(userAgent)) return null;
  for (const { pattern, name } of IN_APP_BROWSER_PATTERNS) {
    if (pattern.test(userAgent)) return name;
  }
  return null;
}

/**
 * Android intent that opens `url` in the default browser, or null when the UA
 * is not Android. iOS WebViews have no equivalent escape hatch.
 */
export function androidBrowserIntentUrl(
  url: string,
  userAgent: string,
): string | null {
  if (!/android/i.test(userAgent)) return null;
  const parsed = new URL(url);
  return (
    `intent://${parsed.host}${parsed.pathname}${parsed.search}` +
    `#Intent;scheme=${parsed.protocol.replace(":", "")}` +
    ";action=android.intent.action.VIEW" +
    `;S.browser_fallback_url=${encodeURIComponent(url)};end`
  );
}
