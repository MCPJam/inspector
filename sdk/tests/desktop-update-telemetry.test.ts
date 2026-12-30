import { expect, it } from "vitest";
import { rebuildSentryEvent } from "../src/internal/telemetry.js";

it("links the next launch outcome without forwarding untrusted updater data", () => {
  const event = {
    message: "private",
    fingerprint: ["private"],
    tags: {
      component: "desktop-updater",
      update_notification: "outcome",
      update_reason: "install_outcome",
      update_stage: "private",
      update_attempt_id: "private",
    },
    contexts: {
      update: {
        install_outcome: "not_installed",
        target_version: "3.37.0+private",
        running_version: "3.28.0",
      },
      update_diagnostics: {
        last_native_domain: "SQRLUpdaterErrorDomain",
        last_native_code: "private",
        timeline: ["private"],
      },
    },
  };
  const result = rebuildSentryEvent(event, { dist: "electron-mac" });
  expect(result.tags).toEqual({
    component: "desktop-updater",
    update_notification: "outcome",
    update_reason: "install_outcome",
    update_install_outcome: "not_installed",
    update_running_version: "3.28.0",
    update_native_domain: "SQRLUpdaterErrorDomain",
  });
  expect(JSON.stringify(result)).not.toContain("private");
  expect(rebuildSentryEvent(event).tags).toEqual({});
  event.tags.update_reason = "private";
  expect(rebuildSentryEvent(event, { dist: "electron-win" }).tags).toEqual({});
});
