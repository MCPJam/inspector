import { useRef } from "react";
import {
  withoutTaskAnswersCheck,
  type ConformanceSelection,
} from "@/shared/conformance-settings";
import {
  useNewChecksEnabled,
  useTasksUpdateCheckEnabled,
} from "@/components/conformance/conformance-catalogs";

/**
 * A ref a run reads when it starts: its picks minus the checks this user
 * can't see, and whether this user sees the checks behind
 * `conformance-new-checks`. The run passes that answer to everything that
 * builds its requests.
 */
export function useShownSelectionRef(selection?: ConformanceSelection) {
  const updateCheck = useTasksUpdateCheckEnabled();
  const newChecks = useNewChecksEnabled();
  const shown = {
    selection: updateCheck
      ? selection
      : withoutTaskAnswersCheck(selection, newChecks),
    newChecks,
  };
  const shownRef = useRef(shown);
  shownRef.current = shown;
  return shownRef;
}
