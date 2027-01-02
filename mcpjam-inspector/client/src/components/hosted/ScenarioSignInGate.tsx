import { LockKeyhole } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { StudyStageCard } from "@/components/hosted/study-frame/StudyStageCard";

export function ScenarioSignInGate({
  onSignIn,
  onSignUp,
}: {
  onSignIn: () => void;
  onSignUp: () => void;
}) {
  return (
    <StudyStageCard
      icon={LockKeyhole}
      titleId="scenario-sign-in-title"
      titleAs="h1"
      title="Sign in to preview this study"
      body="Sign in or create an account to view the study and take part in the test."
      actions={
        <>
          <Button size="lg" onClick={onSignIn}>
            Sign in
          </Button>
          <Button size="lg" variant="outline" onClick={onSignUp}>
            Create an account
          </Button>
        </>
      }
      footnote="You’ll return to this link after signing in. Previewing won’t start a test."
    />
  );
}
