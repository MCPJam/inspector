import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type {
  ErrorReport,
  TelemetryReport,
} from "@/components/client-workspace/client-page-services";

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/error-reporting", () => ({
  reportCaught: vi.fn(),
  reportPossiblyOurFailure: vi.fn(),
}));
vi.mock("@/lib/sentry-message", () => ({ captureSentryMessage: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/lib/feature-flags", () => ({ useFeatureFlagEnabled: vi.fn() }));

import { track } from "@/lib/analytics";
import { reportPossiblyOurFailure } from "@/lib/error-reporting";
import { captureSentryMessage } from "@/lib/sentry-message";
import { toast } from "@/lib/toast";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { INSPECTOR_PAGE_SERVICES } from "../inspector-page-services";

const { telemetry } = INSPECTOR_PAGE_SERVICES;

// `reportError` is covered by error-boundary.test.tsx.
describe("INSPECTOR_PAGE_SERVICES", () => {
  it("tracks with analytics' own track", () => {
    expect(telemetry.track).toBe(track);
  });

  it("reports a server failure as possibly the Inspector's own", () => {
    const error = new Error("socket hang up");
    const report: ErrorReport = {
      source: "widget_tool_run",
      extra: { toolName: "search" },
    };

    telemetry.reportServerFailure(error, report);

    expect(reportPossiblyOurFailure).toHaveBeenCalledExactlyOnceWith(
      error,
      report,
    );
  });

  it("files a diagnostic as a Sentry message", () => {
    const report: TelemetryReport = {
      level: "warning",
      tags: { source: "csp_violation" },
    };

    telemetry.reportMessage("An App's frame was blocked", report);

    expect(captureSentryMessage).toHaveBeenCalledExactlyOnceWith(
      "An App's frame was blocked",
      report,
    );
  });

  it("shows a failure notice as an error toast", () => {
    INSPECTOR_PAGE_SERVICES.notifyError("Execution failed: timeout");

    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "Execution failed: timeout",
    );
  });

  it.each([
    [true, true],
    [false, false],
    [undefined, false],
  ])("reads PostHog's %s as %s", (value, on) => {
    vi.mocked(useFeatureFlagEnabled).mockReturnValue(value);

    const { result } = renderHook(() =>
      INSPECTOR_PAGE_SERVICES.useFeatureFlag("skills-enabled"),
    );

    expect(result.current).toBe(on);
    expect(useFeatureFlagEnabled).toHaveBeenCalledExactlyOnceWith(
      "skills-enabled",
    );
  });
});
