import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { createMemoryRouter, RouterProvider } from "react-router";
import { expect, userEvent, within } from "storybook/test";
import { Card, CardContent, CardHeader } from "@mcpjam/design-system/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { Switch } from "@mcpjam/design-system/switch";
import type { DecisionResult } from "@/components/access-requests/access-request-api";
import { JoinRequestRows } from "@/components/organization/JoinRequestRows";
import { OrganizationMemberRow } from "@/components/organization/OrganizationMemberRow";
import {
  OwnerPaysNote,
  WorkDomainSettings,
} from "@/components/organization/WorkDomainSettings";
import { MemberListHeader } from "@/components/settings/MemberSearch";
import { SettingsContentFrame } from "@/components/settings/SettingsBreadcrumbs";
import { SettingsPageDescription } from "@/components/settings/SettingsPageDescription";
import { SettingsRail } from "@/components/settings/SettingsRail";
import type {
  OrganizationMember,
  OrganizationMembershipRole,
} from "@/hooks/useOrganizations";
import type {
  WorkDomainDraft,
  WorkDomainSettingsAnswer,
} from "@/hooks/useWorkDomainSettings";
import type { OrganizationAccessRequestRow } from "@/hooks/useWorkOrganizations";

/**
 * Settings, Members & sharing for Acme (Work) (Work account consolidation,
 * task 3B): the join request count in the rail, the admin note under the
 * member list and the Email domain section, with the mock's sample data. Sam
 * Ortiz owns Acme; Riley Gomez is an admin. The page is today's settings frame
 * (the real rail and content frame) at 1280 × 800 for the design targets 3B-3
 * to 3B-7; scroll the content to the bottom for 3B-4 to 3B-7. The member list
 * is drawn from today's rows, and Sharing is a static stand-in for
 * OrganizationSharingPolicyCard, which reads Convex. Saves resolve after a
 * moment; nothing reaches a backend.
 */
const PEOPLE: Array<[string, string, OrganizationMembershipRole]> = [
  ["Sam Ortiz", "sam@acme.com", "owner"],
  ["Riley Gomez", "riley@acme.com", "admin"],
  ["Taylor Brooks", "taylor@acme.com", "member"],
  ["Dana Lee", "dana@partner.example", "guest"],
];

const MEMBERS: OrganizationMember[] = PEOPLE.map(([name, email, role]) => ({
  _id: `member_${email}`,
  organizationId: "org_acme",
  userId: `user_${email}`,
  email,
  role,
  isOwner: role === "owner",
  addedBy: "user_sam",
  addedAt: 1,
  user: { name, email, imageUrl: "" },
}));

const INVITE: OrganizationMember = {
  _id: "member_new",
  organizationId: "org_acme",
  email: "new@acme.com",
  isOwner: false,
  addedBy: "user_sam",
  addedAt: 1,
  user: null,
};

const JO: OrganizationAccessRequestRow = {
  requestId: "req_jo",
  userId: "user_jo",
  name: "Jo Chen",
  email: "jo@acme.com",
  requestedAt: Date.now(),
};

const SETTINGS: WorkDomainSettingsAnswer = {
  organizationId: "org_acme",
  domain: "acme.com",
  discoverable: true,
  joinWithoutApproval: false,
  revision: 1,
  canEdit: true,
  ownerName: "Sam Ortiz",
};

const PROJECT = "projectaaaaaaaaa";

const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 600));

const decide = () =>
  wait().then((): DecisionResult => ({
    status: "approved",
    access: "granted",
  }));

/** Static copy of OrganizationSharingPolicyCard's layout. */
function SharingStandIn() {
  return (
    <Card className="gap-4 border-0 bg-transparent py-0 shadow-none">
      <CardHeader className="px-0">
        <h2 className="text-lg font-semibold text-accent-foreground">
          Sharing
        </h2>
        <p className="text-sm text-muted-foreground">
          Control who can access shared resources and receive invitations.
        </p>
      </CardHeader>
      <CardContent className="space-y-4 p-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm font-medium">Maximum share access</span>
          <Select value="invited_only">
            <SelectTrigger aria-label="Maximum share access">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="invited_only">Invited users only</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center justify-between gap-3">
          <div className="space-y-1">
            <p className="text-sm font-medium">Organization members only</p>
            <p className="text-xs text-muted-foreground">
              Invites can only go to people already in this organization.
            </p>
          </div>
          <Switch checked={false} aria-label="Organization members only" />
        </div>
      </CardContent>
    </Card>
  );
}

type PageProps = {
  viewer: string;
  requests: OrganizationAccessRequestRow[];
  settings: WorkDomainSettingsAnswer;
  saveFails?: boolean;
};

function MembersPage({ viewer, requests, settings, saveFails }: PageProps) {
  const [current, setCurrent] = useState(settings);
  const isOwner = viewer === "sam@acme.com";
  const save = async (draft: WorkDomainDraft) => {
    await wait();
    if (saveFails) throw new Error("offline");
    setCurrent((old) => ({ ...old, ...draft, revision: old.revision + 1 }));
  };
  return (
    <div className="flex h-svh">
      <SettingsRail
        enabled
        context={{
          organizationId: "org_acme",
          projectId: PROJECT,
          authenticated: true,
          remoteProject: false,
          organizationKind: "work",
        }}
        organizations={[{ _id: "org_acme", name: "Acme" }]}
        projects={[
          { id: PROJECT, name: "Visual Pilot", organizationId: "org_acme" },
        ]}
        defaultHub="home"
        counts={{ "org-members": requests.length }}
      />
      <div className="min-w-0 flex-1 bg-background text-foreground">
        <SettingsContentFrame>
          <Card className="gap-4 border-0 bg-transparent py-0 shadow-none">
            <CardHeader className="px-0">
              <h1 className="text-2xl font-semibold text-accent-foreground">
                Members & sharing
              </h1>
              <SettingsPageDescription>
                Manage organization members, roles, invitations, and sharing
                access.
              </SettingsPageDescription>
            </CardHeader>
            <CardContent className="space-y-6 p-0">
              <div className="overflow-hidden rounded-lg border border-border">
                <MemberListHeader
                  activeCount={MEMBERS.length}
                  pendingCount={1}
                  requestCount={requests.length}
                />
                <JoinRequestRows
                  requests={requests}
                  organizationName="Acme"
                  decide={decide}
                />
                <div className="space-y-1">
                  {MEMBERS.map((member) => (
                    <OrganizationMemberRow
                      key={member._id}
                      member={member}
                      role={member.role}
                      currentUserEmail={viewer}
                      canEditRole={isOwner && member.role !== "owner"}
                      onRoleChange={
                        isOwner && member.role !== "owner"
                          ? () => {}
                          : undefined
                      }
                      onRemove={
                        isOwner && member.role !== "owner"
                          ? () => {}
                          : undefined
                      }
                    />
                  ))}
                </div>
                <div className="space-y-1 pt-2">
                  <OrganizationMemberRow
                    member={INVITE}
                    currentUserEmail={viewer}
                    isPending
                    onRemove={() => {}}
                  />
                </div>
              </div>
              {!isOwner && requests.length > 0 && (
                <OwnerPaysNote members={MEMBERS} />
              )}
            </CardContent>
          </Card>
          <div className="border-t border-border pt-5">
            <SharingStandIn />
          </div>
          <WorkDomainSettings
            organizationName="Acme"
            settings={current}
            save={save}
          />
        </SettingsContentFrame>
      </div>
    </div>
  );
}

function EmailDomainStory(props: PageProps) {
  const [router] = useState(() =>
    createMemoryRouter([{ path: "*", element: <MembersPage {...props} /> }], {
      initialEntries: ["/organizations/org_acme/members"],
    }),
  );
  return <RouterProvider router={router} />;
}

const meta = {
  title: "Work organizations/Email domain",
  component: EmailDomainStory,
  parameters: { layout: "fullscreen" },
  args: { viewer: "sam@acme.com", requests: [], settings: SETTINGS },
} satisfies Meta<typeof EmailDomainStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 3B-3: one waiting request; the rail counts it beside Members & sharing. */
export const Requests: Story = { args: { requests: [JO] } };

/** 3B-4: the owner, Sam, with discovery on and joining without approval off. */
export const Owner: Story = {};

/** 3B-5: an admin, Riley, sees the owner note and the section read-only. */
export const AdminView: Story = {
  args: {
    viewer: "riley@acme.com",
    requests: [JO],
    settings: { ...SETTINGS, canEdit: false },
  },
};

/** 3B-6: Sam turned joining without approval off again and saved. */
export const Saved: Story = {
  args: { settings: { ...SETTINGS, joinWithoutApproval: true } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      canvas.getByRole("switch", { name: "Join without approval" }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Save changes" }));
    await expect(await canvas.findByRole("status")).toHaveTextContent(
      "Email domain settings saved.",
    );
  },
};

/** 3B-7: Sam turned joining without approval on; the save failed. */
export const SaveError: Story = {
  args: { saveFails: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      canvas.getByRole("switch", { name: "Join without approval" }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Save changes" }));
    await expect(await canvas.findByRole("alert")).toBeInTheDocument();
  },
};
