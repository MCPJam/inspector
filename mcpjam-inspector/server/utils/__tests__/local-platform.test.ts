/** The platform a local Inspector reports, as the client's detectPlatform does. */
import { describe, expect, it } from "vitest";
import { localPlatform } from "../local-platform.js";

const node = { node: "24.0.0" } as NodeJS.ProcessVersions;
const electron = { ...node, electron: "40.0.0" } as NodeJS.ProcessVersions;

describe("localPlatform", () => {
  it("is npm outside the desktop app, on every OS", () => {
    expect(localPlatform(node, "darwin")).toBe("npm");
    expect(localPlatform(node, "linux")).toBe("npm");
  });

  it("is the OS in the desktop app", () => {
    expect(localPlatform(electron, "darwin")).toBe("mac");
    expect(localPlatform(electron, "win32")).toBe("win");
    expect(localPlatform(electron, "linux")).toBe("electron");
  });
});
