import { onTestFinished, vi } from "vitest";
import * as config from "@/lib/config";

/** Pin the render-time setting for this case without changing the build. */
export function setHostedModeForTest(hosted: boolean) {
  const mode = vi.spyOn(config, "HOSTED_MODE", "get").mockReturnValue(hosted);
  onTestFinished(() => mode.mockRestore());
}
