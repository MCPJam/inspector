import { renderHook } from "@testing-library/react";
import { useFeatureFlagEnabled } from "posthog-js/react";
import { describe, expect, it, vi } from "vitest";
import {
  SUITES_LANDING_FEATURE_FLAG,
  useSuitesLandingEnabled,
} from "../use-suites-landing-enabled";

vi.mock("posthog-js/react", () => ({ useFeatureFlagEnabled: vi.fn() }));

describe("useSuitesLandingEnabled", () => {
  it.each([undefined, true, false])(
    "returns PostHog's %s unchanged",
    (value) => {
      vi.mocked(useFeatureFlagEnabled).mockReturnValue(value);
      const { result } = renderHook(() => useSuitesLandingEnabled());
      expect(result.current).toBe(value);
      expect(useFeatureFlagEnabled).toHaveBeenCalledWith("eval-suites-landing");
      expect(SUITES_LANDING_FEATURE_FLAG).toBe("eval-suites-landing");
    },
  );
});
