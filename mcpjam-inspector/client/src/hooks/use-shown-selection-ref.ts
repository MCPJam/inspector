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
 * A run's picks, read when it starts, minus checks this user can't see, and
 * whether this user sees the checks behind `conformance-new-checks`: the run
 * passes that answer to everything that builds its requests.
 */
export function useShownSelectionRef(selection?: ConformanceSelection) {
  const updateCheck = useTasksUpdateCheckEnabled();
  const newChecks = useNewChecksEnabled();
  const selectionRef = useRef(selection);
  selectionRef.current = updateCheck
    ? selection
    : withoutTaskAnswersCheck(selection, newChecks);
  const newChecksRef = useRef(newChecks);
  newChecksRef.current = newChecks;
  return { selectionRef, newChecksRef };
}
