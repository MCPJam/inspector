/** The Python driver's handshake marks the SDK's usage events `python` (D40). */
import { describe, expect, it, vi } from "vitest";

const { setSdkLanguage } = vi.hoisted(() => ({ setSdkLanguage: vi.fn() }));
vi.mock("../../src/telemetry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/telemetry.js")>()),
  setSdkLanguage,
}));

import { DRIVER_PROTOCOL_VERSION } from "../../src/driver/protocol/index.js";
import { connectDriver } from "./harness.js";

const hello = (name: string) => ({
  protocolVersion: DRIVER_PROTOCOL_VERSION,
  client: { name, version: "1.0.0" },
});

describe("driver.hello and sdk_language", () => {
  it("marks events python when the Python SDK connects", async () => {
    const h = connectDriver();
    await h.call("driver.hello", hello("python"));
    expect(setSdkLanguage).toHaveBeenCalledWith("python");
    h.close();
  });

  it("leaves other clients' events as typescript", async () => {
    setSdkLanguage.mockClear();
    const h = connectDriver();
    await h.call("driver.hello", hello("test"));
    expect(setSdkLanguage).not.toHaveBeenCalled();
    h.close();
  });
});
