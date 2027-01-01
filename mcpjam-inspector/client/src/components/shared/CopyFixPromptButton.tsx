import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { copyToClipboard } from "@/lib/clipboard";
import { toast } from "@/lib/toast";

export function CopyFixPromptButton({
  getPrompt,
  title,
  label = "Copy fix prompt",
  serverFix,
}: {
  getPrompt: () => string;
  title: string;
  label?: string;
  serverFix?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-9 shadow-none"
      title={title}
      data-testid="finding-copy-prompt"
      data-server-fix={serverFix}
      onClick={async () => {
        if (await copyToClipboard(getPrompt())) {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } else {
          toast.error("Could not copy the fix prompt. Try again.");
        }
      }}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {copied ? "Copied" : label}
    </Button>
  );
}
