import { useEffect } from "react";
import {
  CONFORMANCE_SETUP_PARAM,
  type useAppNavigate,
  type useCurrentLocationParts,
} from "@/lib/app-navigation";

/**
 * Takes `?setup=1` out of the address once the tab has read it, so a refresh
 * or a view change doesn't reopen setup.
 */
export function useDropSetupParam(
  location: ReturnType<typeof useCurrentLocationParts>,
  navigate: ReturnType<typeof useAppNavigate>,
): void {
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (!params.has(CONFORMANCE_SETUP_PARAM)) return;
    params.delete(CONFORMANCE_SETUP_PARAM);
    const query = params.toString();
    navigate(
      `${location.pathname}${query ? `?${query}` : ""}${location.hash}`,
      { replace: true },
    );
  }, [location.search, location.pathname, location.hash, navigate]);
}
