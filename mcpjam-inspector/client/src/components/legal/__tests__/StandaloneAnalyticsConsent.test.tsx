import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PostHog } from "posthog-js";

vi.mock("@/lib/PosthogUtils", () => ({ isPostHogDisabled: false }));

import { StandaloneAnalyticsConsent } from "../StandaloneAnalyticsConsent";

const client = {
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
  is_capturing: vi.fn(() => false),
  clear_opt_in_out_capturing: vi.fn(),
  set_config: vi.fn(),
} as unknown as PostHog;

afterEach(() => {
  window.localStorage.clear();
});

it("asks a visitor who must opt in, using the client it is given", () => {
  window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ = true;
  render(<StandaloneAnalyticsConsent client={client} />);
  fireEvent.click(screen.getByRole("button", { name: "Decline" }));
  expect(client.opt_out_capturing).toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Privacy choices" })).toBeTruthy();
});
