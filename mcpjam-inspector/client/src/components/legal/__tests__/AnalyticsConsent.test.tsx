import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const posthog = vi.hoisted(() => ({
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
  is_capturing: vi.fn(() => false),
  clear_opt_in_out_capturing: vi.fn(),
  set_config: vi.fn(),
}));
vi.mock("posthog-js/react", () => ({ usePostHog: () => posthog }));
vi.mock("@/lib/PosthogUtils", () => ({ isPostHogDisabled: false }));

import {
  AnalyticsConsentBanner,
  AnalyticsConsentFooter,
  AnalyticsConsentSetting,
} from "../AnalyticsConsent";

afterEach(() => {
  window.localStorage.clear();
});

it("asks once, then hides and opts out on Decline", () => {
  window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ = true;
  render(<AnalyticsConsentBanner />);
  fireEvent.click(screen.getByRole("button", { name: "Decline" }));
  expect(posthog.opt_out_capturing).toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "Analytics consent" })).toBeNull();
});

it("points to Settings in the app", () => {
  window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ = true;
  render(<AnalyticsConsentBanner />);
  expect(
    screen.getByText(/You can change this later in Settings, under About\./),
  ).toBeTruthy();
});

it("points to Privacy choices on a page with the footer", () => {
  window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ = true;
  render(
    <>
      <AnalyticsConsentBanner />
      <AnalyticsConsentFooter />
    </>,
  );
  expect(
    screen.getByText(
      /You can change this later from Privacy choices at the bottom of the page\./,
    ),
  ).toBeTruthy();
});

it("shows nothing where consent is not required", () => {
  window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ = false;
  const { container } = render(
    <>
      <AnalyticsConsentBanner />
      <AnalyticsConsentSetting />
    </>,
  );
  expect(container).toBeEmptyDOMElement();
});

it("lets a visitor withdraw consent from Settings", () => {
  window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ = true;
  window.localStorage.setItem("mcpjam-analytics-consent", "granted");
  render(<AnalyticsConsentSetting />);
  const toggle = screen.getByRole("switch", {
    name: /Analytics and session replay/,
  });
  expect(toggle).toBeChecked();
  fireEvent.click(toggle);
  expect(posthog.opt_out_capturing).toHaveBeenCalled();
  expect(toggle).not.toBeChecked();
});

it("lets a visitor who declined elsewhere turn analytics back on", () => {
  window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ = false;
  window.localStorage.setItem("mcpjam-analytics-consent", "denied");
  render(<AnalyticsConsentSetting />);
  const toggle = screen.getByRole("switch", {
    name: /Analytics and session replay/,
  });
  expect(toggle).not.toBeChecked();
  fireEvent.click(toggle);
  expect(posthog.opt_in_capturing).toHaveBeenCalledWith({
    captureEventName: false,
  });
  expect(toggle).toBeChecked();
});

it("lets a visitor on a page without Settings withdraw consent", () => {
  window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ = true;
  window.localStorage.setItem("mcpjam-analytics-consent", "granted");
  render(<AnalyticsConsentFooter />);
  fireEvent.click(screen.getByRole("button", { name: "Privacy choices" }));
  fireEvent.click(
    screen.getByRole("switch", { name: /Analytics and session replay/ }),
  );
  expect(posthog.opt_out_capturing).toHaveBeenCalled();
  expect(window.localStorage.getItem("mcpjam-analytics-consent")).toBe(
    "denied",
  );
});

it("leaves the footer out while the banner is still asking", () => {
  window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ = true;
  const { container } = render(<AnalyticsConsentFooter />);
  expect(container).toBeEmptyDOMElement();
});
