import { hasAnalyticsConsent } from "./analytics-consent";
import { browserDoNotTrack } from "./runtime-config";
import {
  liveTelemetryTransportPolicy,
  postHogOptedOut,
} from "./telemetry-transport-policy";
import { TELEMETRY_POLICY_HEADER } from "../../../shared/posthog-project";

// The SDK reads its remote config once per page, right after it starts. A
// visitor who has not answered, or declined, can still allow analytics later
// on this page, and replay needs that config when they do.
const REMOTE_CONFIG_PATH = /^\/(?:tlm|relay)\/array\/[^/]+\/config$/;

// Already queued batches and retries bypass SDK capture checks, so consent is
// read again when a request leaves.
function withheld(url: string): boolean {
  if (browserDoNotTrack()) return true;
  if (hasAnalyticsConsent()) return postHogOptedOut();
  return !REMOTE_CONFIG_PATH.test(new URL(url, window.location.href).pathname);
}

let restore: (() => void) | undefined;

/** Install before SDK imports: they retain fetch and XHR references. */
export function installTelemetryTransport(): () => void {
  if (restore) return restore;
  const matches = (input: string | URL) => {
    let url: URL;
    try {
      url = new URL(input, window.location.href);
    } catch {
      // Leave invalid app URLs to the browser implementation.
      return false;
    }
    return (
      url.origin === window.location.origin &&
      /^\/(tlm|relay)(\/|$)/.test(url.pathname)
    );
  };
  const livePolicy = liveTelemetryTransportPolicy;
  const originalFetch = window.fetch;
  const originalGlobalFetch = globalThis.fetch;
  const wrapped: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!matches(url)) return originalFetch.call(window, input, init);
    // A 4xx stops PostHog retrying without claiming the relay accepted anything.
    if (withheld(url))
      return Promise.resolve(new Response(null, { status: 403 }));
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    headers.set(TELEMETRY_POLICY_HEADER, livePolicy());
    return originalFetch.call(window, input, { ...init, headers });
  };
  window.fetch = wrapped;
  globalThis.fetch = wrapped;
  const proto = XMLHttpRequest.prototype;
  const open = proto.open;
  const send = proto.send;
  const setHeader = proto.setRequestHeader;
  const destinations = new WeakMap<XMLHttpRequest, boolean>();
  const urls = new WeakMap<XMLHttpRequest, string>();
  proto.open = function (
    _method: string,
    url: string | URL,
    _async: boolean = true,
    _username?: string | null,
    _password?: string | null,
  ) {
    destinations.set(this, matches(String(url)));
    urls.set(this, String(url));
    return Reflect.apply(open, this, arguments);
  };
  proto.setRequestHeader = function (name, value) {
    // Cached retry options must never override the current policy.
    if (
      destinations.get(this) &&
      name.toLowerCase() === TELEMETRY_POLICY_HEADER
    )
      return;
    return setHeader.call(this, name, value);
  };
  proto.send = function (body) {
    if (destinations.get(this)) {
      if (withheld(urls.get(this) ?? "")) return this.abort();
      setHeader.call(this, TELEMETRY_POLICY_HEADER, livePolicy());
    }
    return send.call(this, body);
  };
  restore = () => {
    window.fetch = originalFetch;
    globalThis.fetch = originalGlobalFetch;
    proto.open = open;
    proto.send = send;
    proto.setRequestHeader = setHeader;
    restore = undefined;
  };
  return restore;
}

installTelemetryTransport();
