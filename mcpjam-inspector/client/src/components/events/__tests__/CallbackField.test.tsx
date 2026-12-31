import { afterEach, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@mcpjam/design-system/tooltip";
import { CallbackField } from "../CallbackField";
import { useCallbackForm } from "../use-callback-preference";

function Picker({ projectId }: { projectId: string | null }) {
  const { fields } = useCallbackForm(projectId, "Flights");
  return (
    <TooltipProvider>
      <CallbackField form={fields} />
    </TooltipProvider>
  );
}

const choice = (name: string) => screen.getByRole("radio", { name });
const consent = () => screen.queryByLabelText(/Allow plain HTTP/);

afterEach(() => window.localStorage.clear());

it("offers the MCPJam URL beside the other two, with nothing to accept", () => {
  render(<Picker projectId="project" />);
  expect(choice("This machine")).toBeChecked();
  expect(consent()).toBeVisible();
  expect(screen.getByText(/--insecure-local-receiver/)).toBeVisible();

  fireEvent.click(choice("MCPJam URL"));
  expect(choice("MCPJam URL")).toBeChecked();
  expect(consent()).toBeNull();
  // `events watch` has no flag for it.
  expect(screen.queryByText("CLI flags")).toBeNull();

  fireEvent.click(choice("Custom URL"));
  expect(screen.getByLabelText("Callback URL")).toBeVisible();
});

it("disables only the MCPJam URL without a project, and tells a keyboard user why", async () => {
  render(<Picker projectId={null} />);
  expect(choice("MCPJam URL")).toBeDisabled();
  expect(choice("This machine")).toBeEnabled();
  expect(choice("Custom URL")).toBeEnabled();
  act(() => choice("MCPJam URL").closest("label")!.focus());
  expect(await screen.findByRole("tooltip")).toHaveTextContent(
    "MCPJam URLs need a project",
  );
});
