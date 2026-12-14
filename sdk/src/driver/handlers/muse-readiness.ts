import {
  buildMuseClassificationSheet,
  formatMuseClassificationSheet,
} from "../../muse-readiness/classification.js";
import { gatherMuseReadinessEvidence } from "../../muse-readiness/gather.js";
import { gradeMuseReadiness } from "../../muse-readiness/runner.js";
import { isMuseReadinessResult } from "../../muse-readiness/types.js";
import type { MethodHandlers } from "../context.js";
import type { museReadinessMethods } from "../protocol/muse-readiness.js";

export const museReadinessHandlers: MethodHandlers<
  keyof typeof museReadinessMethods
> = {
  async "functions.gatherMuseReadinessEvidence"({ options }) {
    const { dial, ...rest } = options;
    return gatherMuseReadinessEvidence({
      ...rest,
      ...(dial && { fetchFn: fetch }),
    });
  },
  async "functions.gradeMuseReadiness"({ input }) {
    return gradeMuseReadiness(input);
  },
  async "functions.buildMuseClassificationSheet"({ tools, declared }) {
    return buildMuseClassificationSheet(tools, declared);
  },
  async "functions.formatMuseClassificationSheet"({ rows }) {
    return formatMuseClassificationSheet(rows);
  },
  async "functions.isMuseReadinessResult"({ value }) {
    return isMuseReadinessResult(value);
  },
};
