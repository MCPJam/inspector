import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { InClientPageProvider } from "@/components/client-workspace/in-client-page";
import { withPageServices } from "@/test/page-services";
import { ToolPart } from "../tool-part";
import { readDeviceSignIn } from "../tool-sign-in-links";

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: (state: { themeMode: string }) => unknown) =>
    selector({ themeMode: "light" }),
}));

const GH_OUTPUT = {
  stdout:
    "! First copy your one-time code: 1A2B-3C4D\nOpen this URL to continue in your web browser: https://github.com/login/device\n",
  stderr: "",
  exitCode: 0,
  // Tool output is untrusted: only the https link may become one.
  authUrls: ["https://github.com/login/device", "javascript:alert(1)"],
};

describe("readDeviceSignIn", () => {
  it("reads gh's link and one-time code", () => {
    expect(readDeviceSignIn(GH_OUTPUT)).toEqual({
      urls: ["https://github.com/login/device"],
      code: "1A2B-3C4D",
    });
  });

  it("reads a code printed after the link, on stderr", () => {
    expect(
      readDeviceSignIn({
        stdout: "",
        stderr:
          "To sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the code FQK5HW3UF to authenticate.",
        authUrls: ["https://microsoft.com/devicelogin"],
      }),
    ).toEqual({
      urls: ["https://microsoft.com/devicelogin"],
      code: "FQK5HW3UF",
    });
  });

  it("takes no word of a sentence for a code", () => {
    expect(
      readDeviceSignIn({
        stdout:
          "Enter the code shown on your device at https://example.com/activate",
        authUrls: ["https://example.com/activate"],
      }),
    ).toEqual({ urls: ["https://example.com/activate"] });
  });

  it("shows no code without a link to enter it at", () => {
    expect(
      readDeviceSignIn({ stdout: "your one-time code: 1A2B-3C4D" }),
    ).toEqual({ urls: [] });
    expect(readDeviceSignIn(null)).toEqual({ urls: [] });
    expect(
      readDeviceSignIn({ authUrls: ["http://localhost:8080/device"] }),
    ).toEqual({ urls: [] });
  });
});

function renderBash(wrap: (card: ReactNode) => ReactNode) {
  const card = (
    <ToolPart
      part={{
        type: "tool-bash",
        toolCallId: "call-1",
        state: "output-available",
        input: { command: "gh auth login --web" },
        output: GH_OUTPUT,
      }}
      minimalMode
    />
  );
  return render(<>{wrap(card)}</>, { wrapper: withPageServices() });
}

describe("a command's sign-in on a tool card", () => {
  it("shows on a client page, without opening the card", () => {
    renderBash((card) => (
      <InClientPageProvider value>{card}</InClientPageProvider>
    ));
    const signIn = screen.getByTestId("tool-part-sign-in");
    expect(within(signIn).getAllByRole("link")).toHaveLength(1);
    expect(
      within(signIn).getByRole("link", {
        name: "https://github.com/login/device",
      }),
    ).toHaveAttribute("href", "https://github.com/login/device");
    expect(signIn).toHaveTextContent(
      "Enter the code 1A2B-3C4D when the page asks for it.",
    );
  });

  it("stays as it was where the card is no client page's", () => {
    renderBash((card) => card);
    expect(screen.queryByTestId("tool-part-sign-in")).not.toBeInTheDocument();
  });
});
