import { ErrorCard } from "@/components/ui/error-card";

interface TopupResendNoticeProps {
  onSendAgain: () => void;
  onDismiss?: () => void;
}

export function TopupResendNotice({
  onSendAgain,
  onDismiss,
}: TopupResendNoticeProps) {
  return (
    <div data-testid="topup-resend-notice">
      <ErrorCard
        title="Couldn't resend your message"
        error="Your credits were added, but this message couldn't be sent automatically. Send it again to continue."
        density="card"
        action={{ label: "Send again", onClick: onSendAgain }}
        onDismiss={onDismiss}
      />
    </div>
  );
}
