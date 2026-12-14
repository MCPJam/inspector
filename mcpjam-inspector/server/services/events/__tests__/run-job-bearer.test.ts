import { describe, expect, it, vi } from "vitest";
import { checkpointRenewedBearer } from "../run-job-bearer.js";

describe("checkpointRenewedBearer", () => {
  it("takes each new token a checkpoint's answer carries, and tells its listeners", () => {
    const bearer = checkpointRenewedBearer({
      bearer: "job-1",
      bearerExpiresAt: 1,
    });
    const listener = vi.fn();
    bearer.onRenew(listener);

    bearer.renewFrom({
      ok: true,
      credentials: { bearer: "job-2", bearerExpiresAt: 2 },
    });

    expect(bearer.current()).toBe("job-2");
    expect(bearer.last()).toBe("job-2");
    expect(listener).toHaveBeenCalledWith("job-2");
  });

  it("keeps its token for an answer with no token, a broken one, or the same one", () => {
    const bearer = checkpointRenewedBearer({
      bearer: "job-1",
      bearerExpiresAt: 1,
    });
    const listener = vi.fn();
    bearer.onRenew(listener);

    for (const answer of [
      undefined,
      null,
      { ok: true },
      { ok: true, credentials: { bearer: 7, bearerExpiresAt: 2 } },
      { ok: true, credentials: { bearer: "job-1", bearerExpiresAt: 2 } },
    ]) {
      bearer.renewFrom(answer);
    }

    expect(bearer.current()).toBe("job-1");
    expect(listener).not.toHaveBeenCalled();
  });
});
