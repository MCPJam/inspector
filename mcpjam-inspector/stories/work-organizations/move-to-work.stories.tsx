import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Trash2 } from "lucide-react";
import { expect, userEvent, within } from "storybook/test";
import { Button } from "@mcpjam/design-system/button";
import { MoveToWorkPanel } from "@/components/organization/MoveToWorkSection";
import { OrganizationGeneralDetails } from "@/components/organization/OrganizationGeneralDetails";
import type { ProjectMove, ProjectMovePreview } from "@/hooks/useProjectMoves";

/**
 * Move Personal Org to Work Org in General settings (Work account
 * consolidation, task 3C), with the mock's sample data: Sam owns Acme and
 * moves Visual Pilot and Excalidraw demo out of Sam's Org. The page around the
 * section is today's General page, in a 672px column with 40px padding, for
 * the design targets 3C-1 to 3C-5 at 1280 × 800. The calls are stand-ins: Move
 * runs for a moment and lands on done; Move back runs and lands on moved back.
 */
const PREVIEW: ProjectMovePreview = {
  from: { organizationId: "org_sam", name: "Sam's Org" },
  to: { organizationId: "org_acme", name: "Acme", domain: "acme.com" },
  projects: [
    { projectId: "p_visual", name: "Visual Pilot", selected: true },
    { projectId: "p_excalidraw", name: "Excalidraw demo", selected: true },
  ],
  collaborators: {
    members: 1,
    guests: 1,
    guestEmails: ["dana@partner.example"],
  },
  remainingProjects: 0,
  running: false,
};

/** The server's answer for the ticked ids: Dana is a guest on Excalidraw demo only. */
function previewFor(ids: string[]): ProjectMovePreview {
  const dana = ids.includes("p_excalidraw");
  return {
    ...PREVIEW,
    collaborators: {
      members: 1,
      guests: dana ? 1 : 0,
      guestEmails: dana ? ["dana@partner.example"] : [],
    },
    remainingProjects: PREVIEW.projects.length - ids.length,
  };
}

const DAY = 24 * 60 * 60 * 1000;
const MOVE: ProjectMove = {
  moveId: "move_1",
  status: "done",
  fromOrganizationId: "org_sam",
  toOrganizationId: "org_acme",
  projects: PREVIEW.projects.map(({ projectId, name }) => ({
    projectId,
    name,
  })),
  remainingProjects: 0,
  moveBackUntil: Date.now() + 7 * DAY,
  failureMessage: null,
};

const wait = (ms = 600) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function GeneralPage({
  latest: initial,
  startFails = false,
  openOnMount = false,
}: {
  latest: ProjectMove | null;
  startFails?: boolean;
  openOnMount?: boolean;
}) {
  const [latest, setLatest] = useState(initial);
  const settle = (move: ProjectMove, next: ProjectMove) => {
    setLatest(move);
    void wait(1500).then(() => setLatest(next));
  };
  const start = async (projectIds: string[]) => {
    await wait();
    if (startFails) throw new Error("MOVE_UNAVAILABLE");
    const projects = MOVE.projects.filter((p) =>
      projectIds.includes(p.projectId),
    );
    const remainingProjects = PREVIEW.projects.length - projects.length;
    const moved = { ...MOVE, projects, remainingProjects };
    settle({ ...moved, status: "running", moveBackUntil: null }, moved);
    return MOVE.moveId;
  };
  const moveBack = async (moveId: string) => {
    if (!latest || latest.moveId !== moveId) return;
    await wait();
    settle(
      { ...latest, status: "moving_back" },
      { ...latest, status: "moved_back" },
    );
  };

  return (
    <div className="min-h-screen bg-background p-10 text-foreground">
      <div className="max-w-[672px] space-y-8">
        <OrganizationGeneralDetails
          name="Sam's Org"
          canEdit
          isUploading={false}
          onUpload={() => {}}
          onSave={() => wait()}
        />
        <MoveToWorkPanel
          preview={PREVIEW}
          latest={latest}
          start={start}
          moveBack={moveBack}
          previewFor={previewFor}
          openOnMount={openOnMount}
        />
        <section className="max-w-2xl space-y-4 border-t border-border pt-7">
          <h2 className="text-lg font-semibold text-accent-foreground">
            Danger Zone
          </h2>
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-destructive/40 p-4">
            <div className="min-w-0 flex-1 space-y-1">
              <h3 className="text-sm font-semibold text-accent-foreground">
                Delete organization
              </h3>
              <p className="text-sm text-foreground">
                Permanently delete this organization and its data.
              </p>
            </div>
            <Button variant="destructive">
              <Trash2 aria-hidden="true" className="size-4" />
              Delete Organization
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
}

const meta = {
  title: "Work organizations/Move to Work",
  component: GeneralPage,
  parameters: { layout: "fullscreen" },
  args: { latest: null, startFails: false, openOnMount: false },
} satisfies Meta<typeof GeneralPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 3C-1: the Work owner, Sam, in General settings of Sam's Org. */
export const Default: Story = {};

/** 3C-2: the review dialog, every project ticked and the box unticked. */
export const Review: Story = { args: { openOnMount: true } };

/** 3C-3: Move failed; the dialog stays open with the failure line. */
export const ReviewFailed: Story = {
  args: { openOnMount: true, startFails: true },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(
      await page.findByRole("checkbox", { name: /^I reviewed what moves/ }),
    );
    await userEvent.click(
      page.getByRole("button", { name: "Move 2 projects" }),
    );
    await expect(await page.findByRole("alert")).toBeInTheDocument();
  },
};

/** While the move runs (D49): the projects are read-only. */
export const Moving: Story = {
  args: { latest: { ...MOVE, status: "running", moveBackUntil: null } },
};

/** 3C-4: done, with Move back for 7 days. */
export const Done: Story = { args: { latest: MOVE } };

/** While Move back runs. */
export const MovingBack: Story = {
  args: { latest: { ...MOVE, status: "moving_back" } },
};

/** 3C-5: right after Move back. */
export const MovedBack: Story = {
  args: { latest: MOVE },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByRole("button", { name: "Move back" }));
    await expect(
      await page.findByText("Projects moved back", {}, { timeout: 4000 }),
    ).toBeInTheDocument();
  },
};

/** The engine reversed a move that failed after the dialog closed. */
export const Failed: Story = {
  args: { latest: { ...MOVE, status: "failed", moveBackUntil: null } },
};
