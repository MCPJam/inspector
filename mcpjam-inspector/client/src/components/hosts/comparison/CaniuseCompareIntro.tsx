import type { ThemeMode } from "@/types/preferences/theme";
import { useEffect, useState, type ReactNode } from "react";
import { useReducedMotion } from "framer-motion";
import { ArrowRight } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { useAnnouncementSlot } from "@/components/announcement-slot";
import type { HostComparisonSubject } from "@/lib/host-config-field-schema";
import { clientLogo } from "./CaniuseSite";

const PROMPTS = [
  { name: "elicitation", clients: ["preset:claude", "preset:cursor"] },
  { name: "MCP Apps", clients: ["preset:chatgpt", "preset:claude"] },
  { name: "Events", clients: ["preset:codex", "preset:chatgpt"] },
];
let introSeen = false;

export function CaniuseCompareIntro({
  mode,
  eligible,
  subjects,
  children,
}: {
  mode: ThemeMode;
  eligible: boolean;
  subjects: Readonly<Record<string, HostComparisonSubject>>;
  children: ReactNode;
}) {
  const reduceMotion = useReducedMotion();
  const [step, setStep] = useState(() => (eligible && !introSeen ? 0 : null));
  const slot = useAnnouncementSlot(eligible && !reduceMotion && step !== null);
  const leaving = step === PROMPTS.length;
  const prompt =
    slot.open && step !== null ? PROMPTS[Math.min(step, PROMPTS.length - 1)] : null;

  useEffect(() => {
    if (!slot.open || step === null) return;
    introSeen = true;
    const timer = leaving ? undefined : window.setTimeout(() => setStep(step + 1), 1400);
    function skip(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        (event.key !== "ArrowRight" && event.key !== "Escape")
      ) return;
      event.preventDefault();
      setStep(null);
    }
    window.addEventListener("keydown", skip);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", skip);
    };
  }, [slot.open, step, leaving]);

  return (
    <div className="relative h-full min-w-0">
      {prompt && (
        <div
          ref={slot.contentRef}
          className={`${mode} caniuse-intro absolute inset-0 z-[60]`}
          data-leaving={leaving || undefined}
          onAnimationEnd={(event) => {
            if (leaving && event.target === event.currentTarget) setStep(null);
          }}
        >
          <div
            aria-hidden="true"
            className="h-full pt-24 sm:pt-36"
            onPointerDown={() => setStep(null)}
          >
            <div className="caniuse-wrap caniuse-hero flex flex-wrap items-baseline gap-x-[0.23em] gap-y-1 font-bold">
              <span className="caniuse-reveal">Can I use</span>
              <span
                key={prompt.name}
                className="caniuse-prompt inline-flex min-w-0 flex-wrap items-center gap-x-[0.21em] gap-y-1"
              >
                <span className="text-primary">{prompt.name}</span> in
                {prompt.clients.map((id) => {
                  const subject = subjects[id];
                  return subject && (
                    <img
                      key={id}
                      src={clientLogo(subject, mode)}
                      alt=""
                      className="size-11 rounded-lg border border-border bg-card p-1.5 object-contain sm:size-14"
                    />
                  );
                })}
                ?
              </span>
            </div>
          </div>
          <Button
            type="button"
            onClick={() => setStep(null)}
            variant="ghost"
            aria-keyshortcuts="ArrowRight Escape"
            className="absolute right-4 bottom-6 h-11 bg-background text-base text-foreground hover:bg-muted focus-visible:ring-foreground sm:right-8 sm:bottom-8"
          >
            <span className="underline decoration-primary decoration-2 underline-offset-4">
              Skip intro
            </span>
            <kbd aria-hidden="true" className="hidden rounded border border-border px-1 py-0.5 sm:block">
              <ArrowRight className="size-4" />
            </kbd>
          </Button>
        </div>
      )}
      <div className="contents" onFocusCapture={() => setStep(null)}>
        {children}
      </div>
    </div>
  );
}
