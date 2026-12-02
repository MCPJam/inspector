import { act, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const appBootstrap = vi.hoisted(() => vi.fn());
const caniuseBootstrap = vi.hoisted(() => vi.fn());

beforeEach(() => {
  vi.resetModules();
  appBootstrap.mockReset();
  caniuseBootstrap.mockReset();
  vi.doMock("../app-bootstrap", () => {
    appBootstrap();
    return {};
  });
  vi.doMock("../caniuse-bootstrap", () => {
    caniuseBootstrap();
    return {};
  });
  // jsdom serves from localhost; treat it as caniuse.dev.
  vi.doMock("../lib/vanity-landing-hosts", async () => {
    const actual = await vi.importActual<
      typeof import("../lib/vanity-landing-hosts")
    >("../lib/vanity-landing-hosts");
    return {
      ...actual,
      isCaniuseLandingHost: () => true,
      isCaniuseSitePage: (_hostname: string, pathname: string) =>
        actual.isCaniuseSitePage("caniuse.dev", pathname),
    };
  });
  window.isElectron = false;
  document.body.innerHTML = '<div id="root"></div>';
  sessionStorage.clear();
});

it.each(["/", "/capabilities/elicitation"])(
  "boots %s on caniuse.dev without the app bundle",
  async (path) => {
    window.history.replaceState({}, "", path);
    await act(async () => {
      await import("../main");
    });
    expect(caniuseBootstrap).toHaveBeenCalledOnce();
    expect(appBootstrap).not.toHaveBeenCalled();
    expect(screen.queryByRole("img", { name: "MCPJam" })).toBeNull();
  },
);

it("keeps other caniuse.dev paths on the app bundle", async () => {
  window.history.replaceState({}, "", "/compare?clients=preset:claude");
  await act(async () => {
    await import("../main");
  });
  expect(appBootstrap).toHaveBeenCalledOnce();
  expect(caniuseBootstrap).not.toHaveBeenCalled();
});
