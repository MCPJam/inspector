import { setTimeout as delay } from "node:timers/promises";
import type { Browser, Page } from "playwright";
import type { PublishingPackEvidence } from "@mcpjam/sdk/browser";
import {
  createPublicNetworkPolicy,
  isPublicWebUrl,
} from "../browserd/daemon/public-network.js";
import { startLocalBrowserProxy } from "../browserd/local/egress-proxy.js";

type Result = NonNullable<PublishingPackEvidence["video"]>;
type Observation = Omit<Result, "url">;
const MAX_BYTES = 48 * 1024 * 1024;
const privatePlayer =
  /(?:you need access|request access to (?:this|the) (?:file|video)|sign in to (?:view|watch) this (?:video|file)|this video is private)/i;
const accessDenied: Observation = {
  status: "failed",
  observation:
    "The signed-out browser reached a sign-in or access request. Give reviewers link access and check playback again.",
};
const unavailable: Observation = {
  status: "unverified",
  observation:
    "The signed-out browser could not verify playback. Check the link in a private window and retry.",
};

function safeVideoUrl(value: string) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    isPublicWebUrl(url.href)
  );
}

/** Prove decoded frames advanced. A loaded HTML page or a reachable media file is insufficient. */
export async function observePublishingVideo(
  page: Page,
  url: string,
  signal: AbortSignal,
  playbackTimeoutMs = 8_000,
): Promise<Observation> {
  const response = await page.goto(url, {
    waitUntil: "domcontentloaded",
    timeout: 12_000,
  });
  const status = response?.status();
  if (status === 401 || status === 403) return accessDenied;
  if (status === 404 || status === 410) {
    return {
      status: "failed",
      observation:
        "The walkthrough link returned a missing file. Replace the URL and retry.",
    };
  }
  if (status && status >= 400) return unavailable;

  const attemptedButton = new Set<string>();
  const samples = new Map<string, { seconds: number; frames: number }>();
  let mediaError = false;
  const observationLimit = AbortSignal.any([
    signal,
    AbortSignal.timeout(playbackTimeoutMs),
  ]);
  while (!observationLimit.aborted) {
    const host = new URL(page.url()).hostname;
    if (
      ["accounts.google.com", "login.microsoftonline.com"].includes(host) ||
      (await page.locator('input[type="password"]:visible').count()) ||
      (await page.getByText(privatePlayer).first().isVisible())
    )
      return accessDenied;
    for (const frame of page.frames().slice(0, 20)) {
      const videos = frame.locator("video:visible");
      const count = Math.min(6, await videos.count());
      for (let i = 0; i < count; i++) {
        const sample = await videos.nth(i).evaluate(async (element) => {
          if (!(element instanceof HTMLVideoElement)) return null;
          element.muted = true;
          if (element.paused && !element.ended && !element.error) {
            await Promise.race([
              element.play().then(
                () => "started",
                () => "rejected",
              ),
              new Promise((resolve) => setTimeout(resolve, 200)),
            ]);
          }
          return {
            src: element.currentSrc,
            seconds: element.currentTime,
            frames: element.getVideoPlaybackQuality().totalVideoFrames,
            width: element.videoWidth,
            error: element.error?.code ?? 0,
          };
        });
        if (!sample) continue;
        mediaError ||= sample.error > 0;
        const key = frame.url() + "#" + i + "#" + sample.src;
        const prior = samples.get(key);
        if (
          prior &&
          sample.width > 0 &&
          sample.seconds > prior.seconds + 0.12 &&
          sample.frames > prior.frames
        ) {
          return {
            status: "passed",
            observation:
              "The signed-out browser played the walkthrough and decoded advancing video frames.",
          };
        }
        if (!prior)
          samples.set(key, { seconds: sample.seconds, frames: sample.frames });
      }
      if (!attemptedButton.has(frame.url())) {
        const button = frame
          .getByRole("button", {
            name: /^play(?: video| recording| walkthrough)?$/i,
          })
          .first();
        if (await button.isVisible()) {
          attemptedButton.add(frame.url());
          await button.click({ timeout: 1000 });
        }
      }
    }
    try {
      await delay(250, undefined, { signal: observationLimit });
    } catch (error) {
      if (!observationLimit.aborted) throw error;
    }
  }
  return mediaError
    ? {
        status: "failed",
        observation:
          "The signed-out browser's video player reported a playback error. Check the media source or upload another recording.",
      }
    : unavailable;
}

let active = 0;
export async function verifyPublishingVideo(
  url: string,
  signal?: AbortSignal,
): Promise<Result> {
  if (!safeVideoUrl(url))
    return {
      url: "",
      status: "failed",
      observation:
        "Enter a public HTTPS walkthrough URL without embedded credentials.",
    };
  if (active >= 3)
    return {
      url,
      status: "unverified",
      observation:
        "Other walkthroughs are being verified. Retry playback shortly.",
    };
  if (signal?.aborted) return { url, ...unavailable };
  active++;
  const deadline = AbortSignal.timeout(22_000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let proxy: Awaited<ReturnType<typeof startLocalBrowserProxy>> | undefined;
  let browser: Browser | undefined;
  const cancel = () => {
    void browser?.close();
  };
  try {
    proxy = await startLocalBrowserProxy(createPublicNetworkPolicy(), {
      maxTransferBytes: MAX_BYTES,
    });
    // The desktop app packages Playwright, so with Chromium installed this
    // captures there too; without it, the launch fails into `unavailable`.
    const { chromium } = await import("playwright");
    browser = await chromium.launch({
      timeout: 8_000,
      headless: true,
      chromiumSandbox: true,
      proxy: proxy.proxy,
      args: [
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        "--disable-quic",
        "--disable-background-networking",
        "--autoplay-policy=no-user-gesture-required",
      ],
    });
    stop.throwIfAborted();
    stop.addEventListener("abort", cancel, { once: true });
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    await context.route("**/*", (route) => {
      const destination = route.request().url();
      if (
        !safeVideoUrl(destination) &&
        !destination.startsWith("blob:") &&
        !destination.startsWith("data:")
      )
        return route.abort("blockedbyclient");
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(1500);
    // End observation before the outer deadline so media errors can be distinguished from timeouts.
    const observation = await observePublishingVideo(page, url, stop);
    if (proxy.exhausted())
      return {
        url,
        status: "unverified",
        observation:
          "The walkthrough exceeded the playback check's transfer limit. Try a smaller recording.",
      };
    return { url, ...observation };
  } catch {
    return { url, ...unavailable };
  } finally {
    stop.removeEventListener("abort", cancel);
    try {
      await browser?.close();
    } finally {
      try {
        await proxy?.close();
      } finally {
        active--;
      }
    }
  }
}
