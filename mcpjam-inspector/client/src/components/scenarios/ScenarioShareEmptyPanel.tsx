/**
 * {@link ScenarioShareEmptyPanel} — the empty state for Insights and Findings
 * on a study with no sessions: a self-serve run plus the same invite /
 * copy-link actions, under a heading titled for the tab (`surface`).
 *
 * Copy says STUDY, never "scenario". The product renamed the thing this panel
 * describes; the component, its props and the Convex tables under it did not
 * (see `UserTestingTab`), so the two vocabularies sit side by side in this
 * file on purpose — identifiers are internal, sentences are the product's.
 *
 * This is the only share affordance in the page BODY. The header's `Share`
 * button owns the general case ({@link ScenarioShareDialog}), and full access
 * / invite management lives on the Edit route ({@link ScenarioShareSection}).
 */
import { useState } from "react";
import { ArrowUp, Link2, Mail } from "lucide-react";
import { useConvexAuth } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import {
  type ScenarioSettings,
  useScenarioMutations,
} from "@/hooks/useScenarios";
import { buildScenarioLink } from "@/lib/scenario-session";
import { copyToClipboard } from "@/lib/clipboard";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

const INVITE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function useScenarioShareInvite(scenario: ScenarioSettings) {
  const { upsertScenarioMember } = useScenarioMutations();
  const [email, setEmail] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [isInviting, setIsInviting] = useState(false);

  const shareLink = scenario.link?.token
    ? buildScenarioLink(scenario.link.token, scenario.name)
    : null;
  const displayLink = shareLink?.replace(/^https?:\/\//, "") ?? null;
  const normalizedEmail = email.trim().toLowerCase();
  const emailInvalid =
    Boolean(normalizedEmail) && !INVITE_EMAIL_PATTERN.test(normalizedEmail);

  const handleCopyLink = async () => {
    if (!shareLink) return;
    const ok = await copyToClipboard(shareLink);
    if (ok) toast.success("Link copied");
    else
      toast.error(
        "Couldn't copy the link. Select it in the box to copy it.",
      );
  };

  const handleInvite = async () => {
    if (!normalizedEmail || emailInvalid || isInviting) return;
    setIsInviting(true);
    try {
      await upsertScenarioMember({
        scenarioId: scenario.scenarioId,
        email: normalizedEmail,
        sendInviteEmail: true,
      });
      setEmail("");
      setInviteOpen(false);
      toast.success(`Invited ${normalizedEmail}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to invite");
    } finally {
      setIsInviting(false);
    }
  };

  return {
    shareLink,
    displayLink,
    email,
    setEmail,
    inviteOpen,
    setInviteOpen,
    isInviting,
    normalizedEmail,
    emailInvalid,
    handleCopyLink,
    handleInvite,
  };
}

function InviteByEmailControl({
  id,
  email,
  setEmail,
  inviteOpen,
  setInviteOpen,
  isInviting,
  normalizedEmail,
  emailInvalid,
  handleInvite,
}: {
  id: string;
  email: string;
  setEmail: (value: string) => void;
  inviteOpen: boolean;
  setInviteOpen: (open: boolean) => void;
  isInviting: boolean;
  normalizedEmail: string;
  emailInvalid: boolean;
  handleInvite: () => void;
}) {
  return (
    <Popover open={inviteOpen} onOpenChange={setInviteOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="rounded-lg"
          data-testid={`${id}-invite`}
        >
          <Mail className="mr-1.5 size-3.5" />
          Invite by email
        </Button>
      </PopoverTrigger>
      <PopoverContent align="center" className="w-80 space-y-2 p-3">
        <label className="text-sm font-medium" htmlFor={`${id}-email`}>
          Invite with email
        </label>
        <div className="flex gap-2">
          <Input
            id={`${id}-email`}
            type="email"
            placeholder="name@company.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void handleInvite();
              }
            }}
            aria-invalid={emailInvalid || undefined}
            aria-describedby={emailInvalid ? `${id}-email-error` : undefined}
            className="h-8"
          />
          <Button
            type="button"
            size="sm"
            disabled={!normalizedEmail || emailInvalid || isInviting}
            onClick={() => void handleInvite()}
          >
            {isInviting ? "…" : "Invite"}
          </Button>
        </div>
        {emailInvalid ? (
          <p
            id={`${id}-email-error`}
            role="alert"
            className="text-xs text-destructive"
          >
            Enter a valid email address.
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function ShareActions({
  id,
  shareLink,
  email,
  setEmail,
  inviteOpen,
  setInviteOpen,
  isInviting,
  normalizedEmail,
  emailInvalid,
  handleCopyLink,
  handleInvite,
  showInvite,
  className,
}: {
  id: string;
  shareLink: string | null;
  email: string;
  setEmail: (value: string) => void;
  inviteOpen: boolean;
  setInviteOpen: (open: boolean) => void;
  isInviting: boolean;
  normalizedEmail: string;
  emailInvalid: boolean;
  handleCopyLink: () => void;
  handleInvite: () => void;
  showInvite: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn("flex shrink-0 flex-wrap items-center gap-2", className)}
    >
      {showInvite ? (
        <InviteByEmailControl
          id={id}
          email={email}
          setEmail={setEmail}
          inviteOpen={inviteOpen}
          setInviteOpen={setInviteOpen}
          isInviting={isInviting}
          normalizedEmail={normalizedEmail}
          emailInvalid={emailInvalid}
          handleInvite={handleInvite}
        />
      ) : null}
      <Button
        type="button"
        size="sm"
        className="rounded-lg"
        disabled={!shareLink}
        onClick={() => void handleCopyLink()}
        data-testid={`${id}-copy`}
      >
        <Link2 className="mr-1.5 size-3.5" />
        Copy link
      </Button>
    </div>
  );
}

/**
 * What the panel's heading and lede say on each tab it stands in for. The
 * actions below them are the same everywhere — only the promise of what the
 * page will show differs, and naming the wrong tab reads as a routing bug.
 */
const EMPTY_COPY = {
  insights: {
    title: "Insights start with the first session.",
    body: "Once someone runs this study, this page maps where they reached their goal, where they stalled, and the themes that repeat across sessions.",
  },
  findings: {
    title: "Findings start with the first session.",
    body: "Once someone runs this study, this page summarizes how testers did on their goals, and where each kind of tester got stuck.",
  },
} as const;

/**
 * The Insights / Findings empty state — the two ways to get a first session, in the order
 * they cost the reader: run it yourself, or send it to a tester.
 *
 * The header's `Share` button is always there too; this panel repeats copy —
 * and, unless the link is already open to anyone, invite — because a first-run
 * page whose only next step is behind a button in the corner reads as a dead
 * end.
 *
 * The composer is a LINK dressed as a chat input, not an input. Typing into a
 * real field whose text we then discard (the guest runtime takes no prefill)
 * would be a lie the second character exposes; a door shaped like the room
 * behind it is not.
 */
export function ScenarioShareEmptyPanel({
  scenario,
  surface = "insights",
}: {
  scenario: ScenarioSettings;
  /** Which tab this stands in for — Findings reuses it for an unrun study. */
  surface?: keyof typeof EMPTY_COPY;
}) {
  const copy = EMPTY_COPY[surface];
  const { isAuthenticated } = useConvexAuth();
  const share = useScenarioShareInvite(scenario);
  // Same gate as the header Open preview: a broken environment won't open
  // for testers either, so framing it here would only mislead.
  const canOpenPreview = Boolean(share.shareLink && !scenario.environmentError);

  return (
    <div
      className="flex h-full flex-col overflow-y-auto px-6 py-10"
      data-testid="user-testing-share-empty"
    >
      {/* `my-auto` rather than `justify-center`: a centered flex child in a
          scroll container has its overflow clipped off the TOP, unreachable. */}
      <div className="mx-auto my-auto w-full max-w-lg animate-in fade-in duration-500">
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          {copy.title}
        </h2>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
          {copy.body}
        </p>

        {canOpenPreview ? (
          <>
            <div className="group relative mt-6">
              {/* Warmth on approach, not at rest — a permanent glow would
                  just tint the page the way the old panel did. */}
              <div
                aria-hidden
                className="pointer-events-none absolute -inset-3 rounded-[1.75rem] bg-primary/[0.07] opacity-0 blur-xl transition-opacity duration-300 group-hover:opacity-100"
              />
              {/* The tester link is a credential: kept out of autocapture
                  and both replays (the repo's secret-surface convention). */}
              <a
                href={share.shareLink!}
                target="_blank"
                rel="noreferrer"
                aria-label="Try the study yourself. Opens the live study in a new tab"
                data-testid="user-testing-share-empty-preview"
                data-ph-no-capture
                className={cn(
                  "ph-no-capture rr-block",
                  "relative flex w-full items-center gap-3 rounded-2xl border border-border/70 bg-card px-4 py-3.5 shadow-sm",
                  "transition-all duration-200 hover:border-primary/40 hover:shadow-md",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                )}
              >
                <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
                  Try it yourself. Ask it something
                  <span
                    aria-hidden
                    className="ml-1 inline-block h-[1.05em] w-px translate-y-[0.2em] bg-primary animate-[blink_1.15s_ease-in-out_infinite]"
                  />
                </span>
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-transform duration-200 group-hover:scale-105">
                  <ArrowUp className="size-4" />
                </span>
              </a>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground/80">
              Opens the live study in a new tab. Your run lands here like any
              tester&apos;s.
            </p>
          </>
        ) : (
          <p
            className="mt-6 rounded-xl border border-border/60 bg-muted/30 px-4 py-3 text-sm text-muted-foreground"
            data-testid="user-testing-share-empty-blocked"
          >
            {share.shareLink ? (
              <>
                This study can&apos;t be opened right now. Its environment
                isn&apos;t resolving, so the link won&apos;t load for you or a
                tester.
                {/* The BACKEND'S OWN reason, not just the fact of a failure.
                    It already distinguishes "resolves to no servers", "is
                    archived", and "references a host that no longer exists" —
                    each with a different fix — and this panel used to
                    flatten all of them into the sentence above, leaving the
                    creator to guess. */}
                {scenario.environmentError?.message ? (
                  <span
                    className="mt-1.5 block text-foreground"
                    data-testid="user-testing-share-empty-blocked-reason"
                  >
                    {scenario.environmentError.message}
                  </span>
                ) : null}
              </>
            ) : (
              "No share link yet."
            )}
          </p>
        )}

        <div className="my-7 flex items-center gap-3">
          <span className="h-px flex-1 bg-border/60" />
          <span className="shrink-0 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground/70">
            or send it to a tester
          </span>
          <span className="h-px flex-1 bg-border/60" />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className="ph-no-capture rr-block min-w-0 flex-1 basis-full truncate rounded-lg border border-border/60 bg-muted/30 px-3 py-1.5 font-mono text-xs text-muted-foreground sm:basis-0"
            data-ph-no-capture
            title={share.shareLink ?? undefined}
          >
            {share.displayLink ?? "No share link yet."}
          </span>
          <ShareActions
            id="user-testing-share-empty"
            // This is the screen a study lands on right after it is created.
            // Having already chosen "anyone with the link", being asked for an
            // email here reads as a second, redundant step — copying the link
            // is the whole job (BB-205).
            showInvite={isAuthenticated && scenario.mode !== "anyone_with_link"}
            {...share}
          />
        </div>
      </div>
    </div>
  );
}
