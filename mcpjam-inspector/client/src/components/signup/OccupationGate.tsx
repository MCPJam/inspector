import { FormEvent, useState } from "react";
import { useMutation } from "convex/react";
import { usePostHog } from "posthog-js/react";
import { ArrowRight, Check, Loader2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { track } from "@/lib/analytics";
import { cn } from "@/lib/utils";

const OCCUPATION_SUGGESTIONS = [
  "Software Engineer",
  "Product Manager",
  "Engineering Manager",
  "Platform Engineer",
  "Other",
];

interface OccupationGateProps {
  userId?: string | null;
  email?: string | null;
  /** Keeps the form disabled and Continue spinning while the next step loads. */
  busy?: boolean;
  /** Runs once the role is saved, to start loading the next step. */
  onSaved?: () => void;
}

export function OccupationGate({
  userId,
  email,
  busy = false,
  onSaved,
}: OccupationGateProps) {
  const posthog = usePostHog();
  const updateOccupation = useMutation("users:updateOccupation" as any);
  const [occupation, setOccupation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const isSubmitting = isSaving || busy;

  const trimmedOccupation = occupation.trim();
  const canSubmit = trimmedOccupation.length > 0 && !isSubmitting;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!trimmedOccupation) {
      setError("Enter your role to continue.");
      return;
    }

    setIsSaving(true);
    setError(null);

    try {
      await updateOccupation({ occupation: trimmedOccupation });
      onSaved?.();
      try {
        posthog.setPersonProperties({ occupation: trimmedOccupation });
        track("signup_occupation_submitted", {
          location: "signup_occupation_gate",
          occupation: trimmedOccupation,
        });
        posthog.register({ occupation: trimmedOccupation });
      } catch (analyticsError) {
        console.error(
          "[signup] Failed to track occupation submission",
          analyticsError,
        );
      }
    } catch (err) {
      console.error("[signup] Failed to save occupation", err);
      setError("Could not save your occupation. Please try again.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto flex min-h-screen w-full max-w-lg flex-col justify-center px-6 py-12">
        <div className="mb-10">
          <img src="/mcp_jam.svg" alt="MCPJam" className="mb-8 h-9 w-auto" />
          <h1 className="text-3xl font-semibold tracking-normal">
            What is your role?
          </h1>
          <p className="mt-3 text-sm text-muted-foreground">
            This helps us understand who is using MCPJam.
          </p>
        </div>

        <form onSubmit={handleSubmit} aria-busy={isSubmitting}>
          <label htmlFor="occupation" className="sr-only">
            Role
          </label>
          <Input
            id="occupation"
            name="occupation"
            value={occupation}
            onChange={(event) => {
              if (isSubmitting) return;
              setOccupation(event.target.value);
              if (error) setError(null);
            }}
            placeholder="Type your role"
            autoComplete="organization-title"
            required
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "occupation-error" : undefined}
            disabled={isSubmitting}
            className="mb-4 h-11 text-base md:text-sm"
            autoFocus
          />

          <p className="mb-3 text-xs font-semibold uppercase tracking-widest text-muted-foreground">
            Suggestions
          </p>

          <div className="flex flex-wrap gap-2">
            {OCCUPATION_SUGGESTIONS.map((suggestion) => {
              const isSelected =
                occupation.trim().toLowerCase() === suggestion.toLowerCase();
              return (
                <button
                  key={suggestion}
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    if (isSubmitting) return;
                    setOccupation(suggestion);
                    if (error) setError(null);
                  }}
                  className={cn(
                    "flex items-center gap-1.5 rounded-full border px-4 py-2 text-sm font-medium transition-all duration-150",
                    isSelected
                      ? "border-primary bg-primary text-primary-foreground shadow-sm"
                      : "border-border bg-background text-foreground hover:-translate-y-px hover:border-primary hover:bg-primary hover:text-primary-foreground hover:shadow-md",
                  )}
                >
                  {isSelected && <Check className="h-3.5 w-3.5" />}
                  {suggestion}
                </button>
              );
            })}
          </div>

          {error ? (
            <p
              id="occupation-error"
              role="alert"
              className="mt-3 text-sm text-destructive"
            >
              {error}
            </p>
          ) : null}

          <hr className="my-6 border-border" />

          <Button type="submit" disabled={!canSubmit} className="w-full">
            {isSubmitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ArrowRight className="h-4 w-4" />
            )}
            Continue
          </Button>
        </form>

        {email ? (
          <p className="mt-6 text-xs text-muted-foreground">
            Signed in as {email}
          </p>
        ) : userId ? (
          <p className="mt-6 text-xs text-muted-foreground">
            Signed in to MCPJam
          </p>
        ) : null}
      </div>
    </main>
  );
}
