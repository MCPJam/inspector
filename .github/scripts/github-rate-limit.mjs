// Waiting out GitHub's API rate limit in a release gate instead of failing it.
//
// A workflow's token shares one hourly quota with every other run in the
// repository. When `main` takes a burst of merges, dozens of runs spend it,
// and a gate that polls for an hour or more (the staging gate, the evidence
// lookup) eventually gets a 403 "API rate limit exceeded". That says nothing
// about the release, so the gate waits for the quota to reset and asks again.

const RESET_MARGIN_MS = 5_000;
const UNKNOWN_RESET_WAIT_MS = 60_000;

const header = (error, name) => {
  const headers = error?.response?.headers ?? {};
  const value = headers[name] ?? headers[name.toLowerCase()];
  return value === undefined || value === null ? null : String(value);
};

/**
 * How long to wait before retrying after `error`, or null when it is not a
 * rate limit. Covers the primary limit (remaining 0, wait for the reset) and
 * the secondary one (Retry-After).
 */
export function rateLimitWaitMs(error, now = Date.now()) {
  if (error?.status !== 403 && error?.status !== 429) return null;
  const retryAfter = header(error, "retry-after");
  if (retryAfter !== null && /^\d+$/.test(retryAfter)) return Number(retryAfter) * 1000;
  const limited =
    header(error, "x-ratelimit-remaining") === "0" || /rate limit/i.test(String(error?.message ?? ""));
  if (!limited) return null;
  const reset = header(error, "x-ratelimit-reset");
  if (reset !== null && /^\d+$/.test(reset)) return Math.max(Number(reset) * 1000 - now, 0) + RESET_MARGIN_MS;
  return UNKNOWN_RESET_WAIT_MS;
}

/**
 * Sends `options` through `request`, and on a rate limit sleeps until the
 * quota resets and sends it again. Gives up, rethrowing the last error, once
 * waiting would pass `deadline` (epoch ms): the gate's own timeout is better
 * spent failing with the real error than being killed mid-sleep.
 */
export async function requestWaitingOutRateLimit(
  request,
  options,
  { deadline = Infinity, now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log = () => {} } = {},
) {
  for (;;) {
    try {
      return await request(options);
    } catch (error) {
      const waitMs = rateLimitWaitMs(error, now());
      if (waitMs === null || now() + waitMs > deadline) throw error;
      log(`GitHub API rate limit reached; waiting ${Math.ceil(waitMs / 1000)} s for it to reset, then retrying.`);
      await sleep(waitMs);
    }
  }
}

/** Makes every request `github` (an Octokit) sends wait out rate limits. */
export function waitOutRateLimits(github, options = {}) {
  github.hook.wrap("request", (request, requestOptions) =>
    requestWaitingOutRateLimit(request, requestOptions, options),
  );
}
