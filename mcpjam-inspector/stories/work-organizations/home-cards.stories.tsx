import type { Meta, StoryObj } from "@storybook/react-vite";
import { MemoryRouter } from "react-router";
import { OrganizationProjects } from "@/components/home/OrganizationProjects";
import { OrgStatsStrip } from "@/components/home/OrgStatsStrip";
import { WorkHomeCards } from "@/components/home/work/WorkHomeCards";
import { WorkJoinedNotice } from "@/components/home/work/WorkJoinedNotice";
import type {
  WorkHomeActions,
  WorkHomeCards as Cards,
} from "@/hooks/useWorkHome";

/**
 * Home's Work organization cards (Work account consolidation, task 3A), with
 * the mock's sample data: Acme at acme.com; Jo asking to join, Alex as its
 * first signup, Sam as its owner and Riley as a member. Each story is Home's
 * column at 1016px wide (1280 × 800 minus the sidebar) for the design targets
 * 3A-1 to 3A-9. The greeting and stats are today's; What's new is a plain
 * stand-in. The calls resolve after a moment; nothing reaches a backend.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.now();

const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 600));
const ACTIONS: WorkHomeActions = {
  ask: wait,
  join: () => wait().then(() => "seat_pending" as const),
  setUp: wait,
  move: wait,
  dismiss: wait,
};

type Stats = [number, number, number, number, number, number];
const PERSONAL_STATS: Stats = [1, 2, 3, 1, 128, 46];
const NEW_STATS: Stats = [1, 1, 0, 0, 0, 0];
const WORK_STATS: Stats = [4, 3, 7, 4, 2400, 860];

const project = (name: string) => ({
  _id: name.toLowerCase().replace(/ /g, "-"),
  name,
});
const PERSONAL_PROJECTS = ["Visual Pilot", "Excalidraw demo"].map(project);
const WORK_PROJECTS = ["Support bot", "Docs search", "Release evals"].map(
  project,
);

const ACME = { organizationId: "org_acme", name: "Acme", domain: "acme.com" };
const COMPANY: NonNullable<Cards["company"]> = {
  ...ACME,
  joinWithoutApproval: false,
  state: "ask",
};
const JO_REQUEST = {
  requestId: "req_jo",
  name: "Jo Chen",
  email: "jo@acme.com",
  requestedAt: NOW,
};

function WhatsNew() {
  return (
    <div className="rounded-xl border border-border bg-card px-4 py-3 text-sm">
      <h3 className="mb-2 font-semibold">What's new</h3>
      <p className="border-t border-border py-2">
        Evaluate runs now show token cost per iteration
      </p>
      <p className="border-t border-border py-2">
        Playground supports MCP Apps in every client
      </p>
    </div>
  );
}

function HomePreview({
  first,
  stats,
  organizationName,
  personalOrganizationName,
  cards,
  projects,
}: {
  first: string;
  stats: Stats;
  organizationName: string;
  personalOrganizationName: string | null;
  cards: Cards;
  projects: { _id: string; name: string }[];
}) {
  const [members, projectCount, servers, suites, toolExecs, messages] = stats;
  return (
    <MemoryRouter initialEntries={["/home"]}>
      <div className="min-h-screen bg-background text-foreground">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-8 sm:px-8">
          {cards.joined ? (
            <WorkJoinedNotice
              joined={cards.joined}
              personalOrganizationName={personalOrganizationName}
              onDismiss={wait}
            />
          ) : null}
          <header className="space-y-2">
            <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">
              Good morning, {first}
            </h1>
            <OrgStatsStrip
              memberCount={members}
              projectCount={projectCount}
              totalServerCount={servers}
              evalSuiteCount={suites}
              toolExecutionCount={toolExecs}
              toolExecutionWindowDays={30}
              messagesSentCount={messages}
              messagesSentWindowDays={30}
            />
          </header>
          <WorkHomeCards
            organizationId={
              cards.joined || cards.requests ? "org_acme" : "org_jo"
            }
            organizationName={organizationName}
            cards={cards}
            personalOrganizationName={personalOrganizationName}
            actions={ACTIONS}
            now={NOW}
          />
          <OrganizationProjects projects={projects} />
          <WhatsNew />
        </div>
      </div>
    </MemoryRouter>
  );
}

const meta = {
  title: "Work organizations/Home cards",
  component: HomePreview,
  parameters: { layout: "fullscreen" },
  args: {
    first: "Jo",
    stats: PERSONAL_STATS,
    organizationName: "Jo's Org",
    personalOrganizationName: "Jo's Org",
    cards: { company: COMPANY },
    projects: PERSONAL_PROJECTS,
  },
} satisfies Meta<typeof HomePreview>;

export default meta;
type Story = StoryObj<typeof meta>;

const inAcme = {
  stats: WORK_STATS,
  organizationName: "Acme",
  projects: WORK_PROJECTS,
};

/** 3A-1: Jo, in Jo's Org, can ask to join Acme (Work). */
export const AskToJoin: Story = {};

/** Acme lets any verified acme.com email join (no target; OQ-3A-1). */
export const JoinWithoutApproval: Story = {
  args: { cards: { company: { ...COMPANY, state: "join" } } },
};

/** 3A-2: Alex, the first signup, owns Acme (Work) until they choose. */
export const Owner: Story = {
  args: {
    first: "Alex",
    stats: NEW_STATS,
    organizationName: "Alex's Org",
    personalOrganizationName: "Alex's Org",
    cards: {
      owner: {
        ...ACME,
        personalOrganizationId: "org_alex",
        personalName: "Alex's Org",
      },
    },
  },
};

/** 3A-3: after Ask to join. */
export const RequestSent: Story = {
  args: { cards: { company: { ...COMPANY, state: "requested" } } },
};

/** 3A-4: an owner or admin declined Jo's request. */
export const Declined: Story = {
  args: { cards: { declined: { ...ACME, requestId: "req_jo" } } },
};

/** 3A-5: Jo, now in Acme (Work), sees the joined notice. */
export const Joined: Story = {
  args: { ...inAcme, cards: { joined: ACME } },
};

/** 3A-6: Sam, Acme's owner, has one waiting request. */
export const OneRequest: Story = {
  args: {
    ...inAcme,
    first: "Sam",
    cards: {
      requests: {
        count: 1,
        names: ["Jo Chen"],
        oldestRequestedAt: NOW,
        newest: JO_REQUEST,
      },
    },
  },
};

/** 3A-7: five requests wait, the oldest for two days. */
export const RequestsStacked: Story = {
  args: {
    ...inAcme,
    first: "Sam",
    cards: {
      requests: {
        count: 5,
        names: ["Jo Chen", "Morgan Park"],
        oldestRequestedAt: NOW - 2 * DAY_MS,
        newest: JO_REQUEST,
      },
    },
  },
};

/** 3A-8: approved, waiting for the owner to pay for the seat. */
export const SeatPending: Story = {
  args: { cards: { company: { ...COMPANY, state: "seat_pending" } } },
};

/** 3A-9: Riley, a member of Acme (Work), sees no card. */
export const Member: Story = {
  args: { ...inAcme, first: "Riley", cards: {} },
};
