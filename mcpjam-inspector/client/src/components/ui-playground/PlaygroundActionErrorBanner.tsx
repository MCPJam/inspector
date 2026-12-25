import { ErrorCard } from "@/components/ui/error-card";

export interface PlaygroundActionError {
  title: string;
  message: string;
}

interface PlaygroundActionErrorBannerProps {
  error: PlaygroundActionError | null;
  onDismiss: () => void;
}

export function PlaygroundActionErrorBanner({
  error,
  onDismiss,
}: PlaygroundActionErrorBannerProps) {
  if (!error) return null;
  return (
    <div className="pb-3" data-testid="playground-action-error">
      <ErrorCard
        title={error.title}
        error={error.message}
        density="card"
        onDismiss={onDismiss}
      />
    </div>
  );
}
