import { environmentOptsOut, isHostedApi } from "./deployment/api-privacy.js";
import { registerLeaseOptOut } from "./deployment/lease-privacy.js";

// The standalone factory has its own lease client and no CLI or managed
// settings context. Keep its existing environment-only deployment policy.
registerLeaseOptOut(
  (url) =>
    isHostedApi(url) &&
    typeof process !== "undefined" &&
    !!process.env &&
    environmentOptsOut(process.env)
);

export * from "./model-factory.js";
