import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { CANIUSE_THEME_KEY } from "@/shared/caniuse-theme";
import { useCaniuseTheme } from "@/lib/use-caniuse-theme";
import CaniuseLoadingScreen from "../../../CaniuseLoadingScreen";
import { CaniuseSite } from "../CaniuseSite";

function Page() {
  const theme = useCaniuseTheme();
  return (
    <MemoryRouter>
      <CaniuseSite theme={theme} current="compare">
        Compare clients
      </CaniuseSite>
    </MemoryRouter>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.removeItem(CANIUSE_THEME_KEY);
});

it("tracks system changes until overridden, restores the choice and resets to System", () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => media);
  const page = render(<Page />);
  const site = () => screen.getByRole("main").closest(".caniuse-site");
  const select = (name: string) =>
    fireEvent.click(screen.getByRole("radio", { name }));
  expect(site()).toHaveClass("light");
  media.matches = true;
  act(() => {
    media.dispatchEvent(new Event("change"));
  });
  expect(site()).toHaveClass("dark");
  select("Light");
  expect(site()).toHaveClass("light");
  page.unmount();
  const loader = render(<CaniuseLoadingScreen />);
  expect(loader.container.firstChild).toHaveClass("bg-white");
  loader.unmount();
  render(<Page />);
  expect(site()).toHaveClass("light");
  select("Dark");
  expect(localStorage.getItem(CANIUSE_THEME_KEY)).toBe("dark");
  media.matches = false;
  act(() => {
    media.dispatchEvent(new Event("change"));
  });
  expect(site()).toHaveClass("dark");
  select("System");
  expect(localStorage.getItem(CANIUSE_THEME_KEY)).toBeNull();
  expect(site()).toHaveClass("light");
});

it("allows an override when storage is blocked", () => {
  vi.stubGlobal("localStorage", {
    getItem() {
      throw new Error("disabled");
    },
    setItem() {
      throw new Error("disabled");
    },
  });
  render(<Page />);
  fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
  expect(screen.getByRole("main").closest(".caniuse-site")).toHaveClass("dark");
});
