import { useState } from "react";
import { CircleCheck, X } from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@mcpjam/design-system/alert";
import { personalLabel, workLabel } from "@/components/signup/CompanyStep";

/**
 * Above Home's greeting after someone joins their company's Work
 * organization. × hides it at once; `onDismiss` tells the server, and a
 * failure is logged while the notice stays hidden.
 */
export function WorkJoinedNotice({
  joined,
  personalOrganizationName,
  onDismiss,
}: {
  joined: { organizationId: string; name: string };
  personalOrganizationName: string | null;
  onDismiss: () => Promise<void>;
}) {
  const [closed, setClosed] = useState(false);
  if (closed) return null;
  const work = workLabel(joined.name);
  return (
    <div className="relative">
      <Alert className="pr-10">
        <CircleCheck aria-hidden="true" />
        <AlertTitle>You joined {work}</AlertTitle>
        <AlertDescription>
          Projects in {work} are below. Your other projects stay in{" "}
          {personalLabel(personalOrganizationName)}.
        </AlertDescription>
      </Alert>
      <button
        type="button"
        aria-label="Dismiss"
        className="absolute top-3 right-3 rounded-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={() => {
          setClosed(true);
          onDismiss().catch((error: unknown) => {
            console.error("[home] Failed to dismiss the joined notice", error);
          });
        }}
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}
