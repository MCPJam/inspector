export const admissionReasons = [
  "invalid_request", "invalid_policy", "invalid_origin", "source_mismatch",
  "authorization_failed", "receipt_required", "receipt_invalid", "receipt_expired",
  "receipt_mismatch", "admission_changed", "admission_inactive", "too_many_views",
  "lease_conflict", "lease_unavailable", "invalid_lease", "configuration_error",
  "server_disconnected", "unexpected", "unknown", "invalid_response",
  "expired_response", "unsafe_proxy", "network_error",
] as const;

export type AdmissionReason = (typeof admissionReasons)[number];
export type LeaseState = "expired" | "closed" | "missing";
