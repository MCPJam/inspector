import type { AdmissionReason, LeaseState } from "../../shared/admission-reasons.js";

export class AdmissionFailure extends Error {
  constructor(
    readonly reason: AdmissionReason,
    message: string,
    readonly leaseState?: LeaseState,
  ) {
    super(message);
  }
}
