import { UserPlus } from "lucide-react";
import { askedToJoinWhen } from "@/components/organization/JoinRequestRows";
import type { WorkHomeCards } from "@/hooks/useWorkHome";
import { buildOrganizationPath, useAppNavigate } from "@/lib/app-navigation";
import { CardButton, CountPill, WorkHomeCard } from "./WorkHomeCard";

const DAY_MS = 24 * 60 * 60 * 1000;

/** "Jo Chen and Morgan Park", then "… and 1 other" or "… and {n} others". */
export function waitingNames(names: string[], count: number): string {
  const others = count - names.length;
  if (others <= 0) return names.join(" and ");
  return `${names.join(", ")} and ${others} ${others === 1 ? "other" : "others"}`;
}

/** How long the oldest request has waited, in whole days. */
export function oldestWait(oldestRequestedAt: number, now: number): string {
  const days = Math.floor((now - oldestRequestedAt) / DAY_MS);
  if (days < 1) return "The oldest arrived today.";
  return `The oldest has waited ${days} ${days === 1 ? "day" : "days"}.`;
}

/**
 * Waiting join requests for owners and admins: one card for one request, one
 * stacked card with the count for several. Both open Members & sharing.
 */
export function WorkRequestsCard({
  organizationId,
  workLabel,
  requests,
  now,
}: {
  organizationId: string;
  workLabel: string;
  requests: NonNullable<WorkHomeCards["requests"]>;
  now?: number;
}) {
  const navigate = useAppNavigate();
  const review = (label: string) => (
    <CardButton
      label={label}
      onClick={() => navigate(buildOrganizationPath(organizationId, "members"))}
    />
  );
  if (requests.count === 1) {
    const { name, email, requestedAt } = requests.newest;
    return (
      <WorkHomeCard
        icon={UserPlus}
        title={`${name?.trim() || email} asked to join ${workLabel}`}
        text={`${email} · ${askedToJoinWhen(requestedAt, now)}. An owner or admin approves or declines.`}
        actions={review("Review request")}
      />
    );
  }
  return (
    <WorkHomeCard
      stacked
      icon={UserPlus}
      title={`${requests.count} people asked to join ${workLabel}`}
      pill={<CountPill>{requests.count} pending</CountPill>}
      text={`${waitingNames(requests.names, requests.count)}. ${oldestWait(requests.oldestRequestedAt, now ?? Date.now())}`}
      actions={review("Review requests")}
    />
  );
}
