import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { expect, it } from "vitest";
import { OrganizationProjects } from "../OrganizationProjects";

function Location() {
  return <output>{useLocation().pathname}</output>;
}

function renderProjects(
  projects: Parameters<typeof OrganizationProjects>[0]["projects"],
) {
  return render(
    <MemoryRouter initialEntries={["/home"]}>
      <OrganizationProjects projects={projects} />
      <Location />
    </MemoryRouter>,
  );
}

it("lists the projects in the server's order and opens one", () => {
  renderProjects([
    { _id: "abcdefghijklmnop", name: "Visual Pilot" },
    { _id: "ponmlkjihgfedcba", name: "Excalidraw demo" },
  ]);
  const section = screen.getByRole("region", { name: "Your projects" });
  expect(section).toBeVisible();
  expect(
    screen.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Open project", "Open project"]);
  fireEvent.click(screen.getByRole("button", { name: "Open Excalidraw demo" }));
  expect(screen.getByRole("status")).toHaveTextContent(
    "/p/ponmlkjihgfedcba/servers",
  );
  fireEvent.click(screen.getByRole("button", { name: "Open Visual Pilot" }));
  expect(screen.getByRole("status")).toHaveTextContent(
    "/p/abcdefghijklmnop/servers",
  );
});

it.each([[[]], [undefined]])("renders nothing for %j", (projects) => {
  renderProjects(projects);
  expect(screen.queryByRole("heading", { name: "Your projects" })).toBeNull();
});
