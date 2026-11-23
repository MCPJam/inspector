import { useMemo } from "react";
import { useMutation } from "convex/react";
import { getFunctionName, makeFunctionReference } from "convex/server";
import { useSoftQuery } from "@/hooks/use-soft-query";
import { useOrganizationQueries } from "@/hooks/useOrganizations";
import {
  completeCompanyStepRef,
  personalOrganizationOf,
} from "@/hooks/useWorkOrganizations";

/**
 * workHome:getCards({ organizationId }), where organizationId is the
 * organization whose Home is open. company, owner and declined show when that
 * organization is NOT the Work organization they name; requests and joined
 * show only when it IS. No field, no card. Names are plain ("Acme").
 */
export type WorkHomeCards = {
  company?: {
    organizationId: string;
    name: string;
    domain: string;
    joinWithoutApproval: boolean;
    state: "ask" | "join" | "requested" | "seat_pending";
  };
  /** Until the owner picks Set up or Move; never dismissible. */
  owner?: {
    organizationId: string;
    name: string;
    domain: string;
    personalOrganizationId: string | null;
    personalName: string | null;
  };
  /** Owners and admins of the Work organization Home shows. */
  requests?: {
    count: number;
    /** Up to 2, newest first: the name, else the email. */
    names: string[];
    oldestRequestedAt: number;
    newest: {
      requestId: string;
      name: string | null;
      email: string;
      requestedAt: number;
    };
  };
  declined?: { organizationId: string; name: string; requestId: string };
  joined?: { organizationId: string; name: string };
};

export type DismissibleWorkCard = "declined" | "joined";

export const getWorkHomeCardsRef = makeFunctionReference<
  "query",
  { organizationId: string },
  WorkHomeCards
>("workHome:getCards");
/** organizationId: the Work organization the card names. */
export const dismissWorkHomeCardRef = makeFunctionReference<
  "mutation",
  { organizationId: string; card: DismissibleWorkCard },
  { ok: true }
>("workHome:dismiss");
export const requestOrganizationAccessRef = makeFunctionReference<
  "mutation",
  { organizationId: string },
  { status: "sent" }
>("projectAccessRequests:requestOrganizationAccess");
export const joinWorkOrganizationRef = makeFunctionReference<
  "mutation",
  { organizationId: string },
  { status: "member" | "seat_pending" }
>("workOrganizations:joinNow");

/** Each call rejects when the server refuses it. */
export type WorkHomeActions = {
  ask: (organizationId: string) => Promise<void>;
  join: (organizationId: string) => Promise<"member" | "seat_pending">;
  setUp: () => Promise<void>;
  move: () => Promise<void>;
  dismiss: (organizationId: string, card: DismissibleWorkCard) => Promise<void>;
};

/**
 * Home's Work organization cards. Soft: `cards` is null while loading, on any
 * error and without an organization, so Home renders as it does today.
 * `viewedOrganizationName` is the plain name of the organization Home shows;
 * `personalOrganizationName` is the viewer's Personal organization.
 */
export function useWorkHome(organizationId: string | null): {
  cards: WorkHomeCards | null;
  viewedOrganizationName: string | null;
  personalOrganizationName: string | null;
  actions: WorkHomeActions;
} {
  const { data } = useSoftQuery<WorkHomeCards>(
    getFunctionName(getWorkHomeCardsRef),
    organizationId ? { organizationId } : "skip",
  );
  const { sortedOrganizations } = useOrganizationQueries({
    isAuthenticated: organizationId !== null,
  });
  const requestAccess = useMutation(requestOrganizationAccessRef);
  const joinNow = useMutation(joinWorkOrganizationRef);
  const completeStep = useMutation(completeCompanyStepRef);
  const dismissCard = useMutation(dismissWorkHomeCardRef);

  const actions = useMemo<WorkHomeActions>(
    () => ({
      ask: async (id) => {
        await requestAccess({ organizationId: id });
      },
      join: async (id) => (await joinNow({ organizationId: id })).status,
      setUp: async () => {
        await completeStep({ choice: "setup" });
      },
      move: async () => {
        await completeStep({ choice: "move" });
      },
      dismiss: async (id, card) => {
        await dismissCard({ organizationId: id, card });
      },
    }),
    [requestAccess, joinNow, completeStep, dismissCard],
  );

  const cards = (organizationId && data) || null;
  const workOrganizationId =
    cards?.declined?.organizationId ??
    cards?.company?.organizationId ??
    organizationId;
  return {
    cards,
    viewedOrganizationName:
      sortedOrganizations.find((org) => org._id === organizationId)?.name ??
      null,
    personalOrganizationName: workOrganizationId
      ? (personalOrganizationOf(sortedOrganizations, workOrganizationId)
          ?.name ?? null)
      : null,
    actions,
  };
}
