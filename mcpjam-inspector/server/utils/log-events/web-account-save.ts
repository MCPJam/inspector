/**
 * What a failed web account save may record besides its error class: the
 * browser daemon's snake_case reason for a profile export it refused or
 * couldn't finish. The daemon's message can quote the vendor page, so only a
 * listed token is kept: the telemetry catalog reads this folder's literal
 * unions as log row fields.
 */
export type WebAccountSaveFailureFields = {
  daemonError?:
    | "profile_export_browser_closed"
    | "profile_export_pages_did_not_close"
    | "profile_exclusions_unavailable"
    | "profile_export_unavailable"
    | "profile_export_failed"
    | "invalid_exclude_origins"
    | "profile_busy"
    | "lease_held";
};

export type WebAccountSaveDaemonCode = NonNullable<
  WebAccountSaveFailureFields["daemonError"]
>;

export const WEB_ACCOUNT_SAVE_DAEMON_CODES = [
  "profile_export_browser_closed",
  "profile_export_pages_did_not_close",
  "profile_exclusions_unavailable",
  "profile_export_unavailable",
  "profile_export_failed",
  "invalid_exclude_origins",
  "profile_busy",
  "lease_held",
] as const satisfies readonly WebAccountSaveDaemonCode[];
