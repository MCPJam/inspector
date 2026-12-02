import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@mcpjam/design-system/alert";
import { Button } from "@mcpjam/design-system/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@mcpjam/design-system/collapsible";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { oldRunCliVersion } from "../../../../shared/cli-reporting-version";
import type { EvalSuiteRun } from "./types";

export function RunCliVersionNotice({
  run,
}: {
  run: Pick<EvalSuiteRun, "launcher">;
}) {
  const version = oldRunCliVersion(run);
  if (!version) return null;
  return (
    <Alert variant="warning" className="mb-4">
      <TriangleAlert aria-hidden="true" />
      <AlertTitle className="line-clamp-none">
        Update your CLI for more detailed reports
      </AlertTitle>
      <AlertDescription>
        <p>
          This run used CLI {version}. Update and rerun for more report details.
        </p>
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="group -ml-2.5"
            >
              More info
              <ChevronDown
                aria-hidden="true"
                className="group-data-[state=open]:rotate-180"
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-2 pt-1">
            <p>Update using</p>
            <code className="block break-all text-foreground">
              npm install -g @mcpjam/cli@latest
            </code>
            <p>
              In CI, remove an older pin or set <code>cli-version: '6'</code>.
            </p>
          </CollapsibleContent>
        </Collapsible>
      </AlertDescription>
    </Alert>
  );
}
