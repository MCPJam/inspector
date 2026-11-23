import { useState } from "react";
import { Building2 } from "lucide-react";
import { ClockPill } from "@/components/organization/ClockPill";
import { personalLabel, workLabel } from "@/components/signup/CompanyStep";
import type {
  WorkHomeActions,
  WorkHomeCards as WorkHomeCardsData,
} from "@/hooks/useWorkHome";
import {
  buildOrganizationPath,
  buildOrganizationSwitchTarget,
  useAppNavigate,
} from "@/lib/app-navigation";
import { toast } from "@/lib/toast";
import { CardButton, WorkHomeCard } from "./WorkHomeCard";
import { WorkRequestsCard } from "./WorkRequestsCard";

type Company = NonNullable<WorkHomeCardsData["company"]>;
type Owner = NonNullable<WorkHomeCardsData["owner"]>;

/** Runs one call at a time for a card; `busy` names the running one. */
function useCardCall<K extends string>() {
  const [busy, setBusy] = useState<K | null>(null);
  const run = async (key: K, call: () => Promise<void>) => {
    setBusy(key);
    try {
      await call();
    } finally {
      setBusy(null);
    }
  };
  return { busy, run };
}

/**
 * Home's Work organization cards, under the greeting: owner, company,
 * declined and waiting requests, each at most once, in that order. States
 * come only from the server's answer.
 */
export function WorkHomeCards({
  organizationId,
  organizationName,
  cards,
  personalOrganizationName,
  actions,
  now,
}: {
  organizationId: string;
  organizationName: string | null;
  cards: WorkHomeCardsData;
  personalOrganizationName: string | null;
  actions: WorkHomeActions;
  now?: number;
}) {
  const [dismissedRequestId, setDismissedRequestId] = useState<string>();
  const { owner, company, requests } = cards;
  const declined =
    cards.declined?.requestId === dismissedRequestId
      ? undefined
      : cards.declined;
  const waiting = requests && requests.count > 0 ? requests : undefined;
  if (!owner && !company && !declined && !waiting) return null;

  // Hidden at once; a failed dismissal is logged and stays hidden.
  const dismissDeclined = (card: NonNullable<typeof declined>) => {
    setDismissedRequestId(card.requestId);
    actions.dismiss(card.organizationId, "declined").catch((error) => {
      console.error("[home] Failed to dismiss the declined card", error);
    });
  };

  return (
    <>
      {owner ? <OwnerCard owner={owner} actions={actions} /> : null}
      {company ? <CompanyCard company={company} actions={actions} /> : null}
      {declined ? (
        <WorkHomeCard
          icon={Building2}
          title={`Your request to join ${workLabel(declined.name)} wasn't approved`}
          text={`If you think this is a mistake, ask an owner or admin at your company. Your projects stay in ${personalLabel(personalOrganizationName)}.`}
          actions={
            <CardButton
              label="Dismiss"
              variant="ghost"
              onClick={() => dismissDeclined(declined)}
            />
          }
        />
      ) : null}
      {waiting ? (
        <WorkRequestsCard
          organizationId={organizationId}
          workLabel={
            organizationName
              ? workLabel(organizationName)
              : "your Work organization"
          }
          requests={waiting}
          now={now}
        />
      ) : null}
    </>
  );
}

function CompanyCard({
  company,
  actions,
}: {
  company: Company;
  actions: WorkHomeActions;
}) {
  const navigate = useAppNavigate();
  const { busy, run } = useCardCall<"ask" | "join">();
  const work = workLabel(company.name);
  if (company.state === "requested" || company.state === "seat_pending") {
    const requested = company.state === "requested";
    return (
      <WorkHomeCard
        icon={Building2}
        title={requested ? `Request sent to ${work}` : `Joining ${work}`}
        pill={
          <ClockPill>
            {requested ? "Waiting for approval" : "Seat payment pending"}
          </ClockPill>
        }
        text={
          requested
            ? "You'll get an email when an owner or admin approves it."
            : `The owner of ${work} approves payment for your seat. You get access once it's paid.`
        }
      />
    );
  }

  const join = company.state === "join";
  const choose = () =>
    run(join ? "join" : "ask", async () => {
      try {
        if (!join) {
          await actions.ask(company.organizationId);
        } else if ((await actions.join(company.organizationId)) === "member") {
          navigate(
            buildOrganizationSwitchTarget(company.organizationId, undefined),
          );
        }
      } catch (error) {
        console.error(`[home] Company card ${company.state} failed`, error);
        toast.error(
          join
            ? `Couldn't join ${work}. Try again.`
            : "Couldn't send your request. Try again.",
        );
      }
    });
  return (
    <WorkHomeCard
      icon={Building2}
      title={`${work} is on MCPJam`}
      text={
        join
          ? `Your company's Work organization for ${company.domain}. Anyone with a verified ${company.domain} email can join.`
          : `Your company's Work organization for ${company.domain}. An owner or admin approves new members.`
      }
      actions={
        <CardButton
          label={join ? `Join ${work}` : "Ask to join"}
          busy={busy !== null}
          onClick={() => void choose()}
        />
      }
    />
  );
}

/** The first signup's choice; it can't be dismissed and goes once they pick. */
function OwnerCard({
  owner,
  actions,
}: {
  owner: Owner;
  actions: WorkHomeActions;
}) {
  const navigate = useAppNavigate();
  const { busy, run } = useCardCall<"setup" | "move">();
  const work = workLabel(owner.name);
  const personal = personalLabel(owner.personalName);

  const setUp = () =>
    run("setup", async () => {
      try {
        await actions.setUp();
        navigate(
          buildOrganizationSwitchTarget(owner.organizationId, undefined),
        );
      } catch (error) {
        console.error("[home] Failed to set up the Work organization", error);
        toast.error(`Couldn't set up ${work}. Try again.`);
      }
    });
  // The review dialog opens either way; it reads the projects itself.
  const move = () =>
    run("move", async () => {
      await actions.move().catch((error: unknown) => {
        console.error("[home] Failed to record the move choice", error);
      });
      if (owner.personalOrganizationId) {
        navigate(
          `${buildOrganizationPath(owner.personalOrganizationId)}?move=review`,
        );
      } else {
        console.error("[home] No Personal organization to move from");
      }
    });

  return (
    <WorkHomeCard
      icon={Building2}
      title={`You're the owner of ${work}`}
      text={`Set it up as a new org, or move the projects in ${personal} into it.`}
      actions={
        <>
          <CardButton
            label={`Set up ${work} as a new org`}
            busy={busy === "setup"}
            disabled={busy !== null}
            onClick={() => void setUp()}
          />
          <CardButton
            label={`Move ${personal} to ${work}…`}
            busy={busy === "move"}
            disabled={busy !== null}
            onClick={() => void move()}
          />
        </>
      }
    />
  );
}
