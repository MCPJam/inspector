import { describe, it, expect } from "vitest";
import { androidBrowserIntentUrl, detectInAppBrowser } from "../in-app-browser";

describe("detectInAppBrowser", () => {
  it("detects LinkedIn in-app browser", () => {
    const ua =
      "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 LinkedInApp";
    expect(detectInAppBrowser(ua)).toBe("LinkedIn");
  });

  it("detects Facebook in-app browser (FBAN)", () => {
    const ua =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/21A329 [FBAN/FBIOS;FBAV/430.0.0]";
    expect(detectInAppBrowser(ua)).toBe("Facebook");
  });

  it("detects Facebook in-app browser (FBAV only)", () => {
    const ua =
      "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36 FBAV/441.0";
    expect(detectInAppBrowser(ua)).toBe("Facebook");
  });

  it("detects Instagram in-app browser", () => {
    const ua =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/21A329 Instagram 300.0";
    expect(detectInAppBrowser(ua)).toBe("Instagram");
  });

  it("detects TikTok in-app browser (BytedanceWebview)", () => {
    const ua =
      "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36 BytedanceWebview";
    expect(detectInAppBrowser(ua)).toBe("TikTok");
  });

  it("detects TikTok in-app browser (musical_ly)", () => {
    const ua =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/21A329 musical_ly";
    expect(detectInAppBrowser(ua)).toBe("TikTok");
  });

  it("detects Twitter in-app browser", () => {
    const ua =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/21A329 Twitter";
    expect(detectInAppBrowser(ua)).toBe("X");
  });

  it("detects Snapchat in-app browser", () => {
    const ua =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/21A329 Snapchat/12.0";
    expect(detectInAppBrowser(ua)).toBe("Snapchat");
  });

  it("detects Pinterest in-app browser", () => {
    const ua =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/21A329 Pinterest/11.0";
    expect(detectInAppBrowser(ua)).toBe("Pinterest");
  });

  it("detects generic Android WebView", () => {
    const ua =
      "Mozilla/5.0 (Linux; Android 12; Pixel 6 Build/SD1A.210817.036; wv) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36";
    expect(detectInAppBrowser(ua)).toBe("this app");
  });

  it("returns null for standard Chrome on Android", () => {
    const ua =
      "Mozilla/5.0 (Linux; Android 12; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
    expect(detectInAppBrowser(ua)).toBeNull();
  });

  it("returns null for standard Safari on iOS", () => {
    const ua =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
    expect(detectInAppBrowser(ua)).toBeNull();
  });

  it("returns null for desktop Chrome", () => {
    const ua =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
    expect(detectInAppBrowser(ua)).toBeNull();
  });

  it("returns null for desktop Firefox", () => {
    const ua =
      "Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0";
    expect(detectInAppBrowser(ua)).toBeNull();
  });

  it("returns null for empty string", () => {
    expect(detectInAppBrowser("")).toBeNull();
  });

  it("returns null for undefined-like input", () => {
    expect(detectInAppBrowser("")).toBeNull();
  });

  // Crawlers must bail BEFORE the in-app-browser loop: Twitterbot's UA
  // contains "Twitter", which would otherwise match the Twitter in-app
  // pattern and send the link-preview fetch to the interstitial page instead
  // of the real document with its OG/Twitter tags.
  it("returns null for Twitterbot (would otherwise match the Twitter pattern)", () => {
    expect(detectInAppBrowser("Twitterbot/1.0")).toBeNull();
  });

  it("returns null for Discordbot", () => {
    expect(
      detectInAppBrowser(
        "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)"
      )
    ).toBeNull();
  });

  it("returns null for Slackbot-LinkExpanding", () => {
    expect(
      detectInAppBrowser(
        "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)"
      )
    ).toBeNull();
  });

  it("returns null for facebookexternalhit", () => {
    expect(
      detectInAppBrowser(
        "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)"
      )
    ).toBeNull();
  });

  it("returns null for Googlebot", () => {
    expect(
      detectInAppBrowser(
        "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"
      )
    ).toBeNull();
  });

  // BOT_OR_CRAWLER_PATTERN anchors "bot" at its end only (`bot\b`, not
  // `\bbot\b`) — a fully word-bounded pattern would stop matching
  // "Twitterbot"/"Discordbot"/"LinkedInBot" entirely, since none of them have
  // a delimiter *before* "bot". This still has to reject a "bot" landing
  // mid-word in an unrelated token, so a genuine in-app-browser human isn't
  // misclassified as a crawler and denied the "open in your browser" page.
  it("still detects a real in-app browser even when the UA has an unrelated mid-word 'bot' token", () => {
    const ua =
      "Mozilla/5.0 (Linux; Android 12; RobotVacuumApp) AppleWebKit/537.36 [FBAN/FBIOS;FBAV/430.0.0]";
    expect(detectInAppBrowser(ua)).toBe("Facebook");
  });
});

describe("androidBrowserIntentUrl", () => {
  it("builds an intent that falls back to the original URL", () => {
    const url = "https://caniuse.dev/?host=claude#top";
    expect(
      androidBrowserIntentUrl(
        url,
        "Mozilla/5.0 (Linux; Android 12; Pixel 6; wv) AppleWebKit/537.36",
      ),
    ).toBe(
      "intent://caniuse.dev/?host=claude#Intent;scheme=https;action=android.intent.action.VIEW;S.browser_fallback_url=" +
        encodeURIComponent(url) +
        ";end",
    );
  });

  it("returns null on iOS", () => {
    expect(
      androidBrowserIntentUrl(
        "https://caniuse.dev",
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Twitter",
      ),
    ).toBeNull();
  });
});
