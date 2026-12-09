import { Button } from "@mcpjam/design-system/button";
import { AgentSetupContent } from "@/components/onboard-agent/AgentSetupContent";

export function AgentStep({
  done,
  initialClient,
  onCopied,
  onConfirm,
  onSkip,
}: {
  done: boolean;
  initialClient?: string;
  onCopied: (agent: string) => void;
  onConfirm: () => void;
  onSkip: () => void;
}) {
  return (
    <AgentSetupContent
      initialClient={initialClient}
      onCopyResult={(agent, copied) => {
        if (copied) onCopied(agent);
      }}
      footer={
        done ? null : (
          <>
            <Button type="button" size="sm" onClick={onConfirm}>
              I&apos;ve added it
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onSkip}>
              Skip
            </Button>
          </>
        )
      }
    />
  );
}
