import { useEffect, useRef } from "react";
import { track } from "@/lib/analytics";

/** What `playground_tab_viewed` reports about who opened the Playground. */
interface PlaygroundTabViewProps {
  activeProjectId?: string | null;
  sharedProjectId?: string | null;
  isSignedInWithWorkOs?: boolean;
  isWorkOsAuthLoading?: boolean;
}

/** Reports one `playground_tab_viewed` per mount of the Playground tab. */
export function usePlaygroundTabViewed(props: PlaygroundTabViewProps) {
  const hasCapturedViewRef = useRef(false);
  useEffect(() => {
    // Wait until auth is settled so the boolean flags reflect the user's
    // real state, not a pre-hydration false. After that, fire exactly once
    // per mount.
    if (hasCapturedViewRef.current) return;
    if (props.isWorkOsAuthLoading) return;
    hasCapturedViewRef.current = true;
    track("playground_tab_viewed", {
      location: "playground_tab",
      has_active_project: !!props.activeProjectId,
      has_shared_project: !!props.sharedProjectId,
      is_signed_in: !!props.isSignedInWithWorkOs,
    });
  }, [
    props.activeProjectId,
    props.sharedProjectId,
    props.isSignedInWithWorkOs,
    props.isWorkOsAuthLoading,
  ]);
}
