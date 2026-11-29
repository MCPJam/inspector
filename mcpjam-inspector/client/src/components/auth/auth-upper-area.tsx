import { useInspectorAuth } from "@/hooks/use-inspector-auth";
import { permalinkSignInOptions } from "@/lib/permalink-signin-return";
import { useConvexAuth } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import { GitHubStarButton } from "@/components/ui/github-star-button";
import { cn } from "@/lib/utils";
import {
  ActiveServerSelector,
  ActiveServerSelectorProps,
} from "@/components/ActiveServerSelector";
import { AgentSidePanelTrigger } from "@/components/mcpjam-agent/AgentSidePanelTrigger";
import { OnboardAgentButton } from "@/components/onboard-agent/OnboardAgentButton";
import { ProjectClientBootstrap } from "@/components/hosts/ProjectClientBootstrap";
import { track } from "@/lib/analytics";
import { captureAppSignInReturnPath } from "@/lib/app-signin-return-path";
import type { ClientBootstrapProps } from "@/components/Header";

interface AuthUpperAreaProps {
  activeServerSelectorProps?: ActiveServerSelectorProps;
  clientBootstrapProps?: ClientBootstrapProps;
}

export function AuthUpperArea({
  activeServerSelectorProps,
  clientBootstrapProps,
}: AuthUpperAreaProps) {
  const { user, signIn, signUp } = useInspectorAuth();
  const { isLoading } = useConvexAuth();

  return (
    <div
      className={cn(
        "ml-auto flex h-full flex-1 items-center gap-2 no-drag min-w-0",
        "@max-[650px]/header:contents",
      )}
    >
      {clientBootstrapProps ? (
        <ProjectClientBootstrap {...clientBootstrapProps} />
      ) : null}
      {activeServerSelectorProps ? (
        <div
          className={cn(
            "flex-1 min-w-0 h-full pr-2 no-drag",
            "@max-[650px]/header:col-span-full @max-[650px]/header:row-start-2",
            "@max-[650px]/header:h-12 @max-[650px]/header:w-full @max-[650px]/header:pr-0",
          )}
        >
          <ActiveServerSelector
            {...activeServerSelectorProps}
            className="h-full"
          />
        </div>
      ) : (
        <div className="flex-1 min-w-0 h-full pr-2 @max-[650px]/header:hidden" />
      )}
      <div
        className={cn(
          "ml-auto flex items-center gap-2 shrink-0",
          "@max-[650px]/header:col-start-2 @max-[650px]/header:row-start-1",
          "@max-[650px]/header:ml-0 @max-[650px]/header:min-w-0 @max-[650px]/header:w-full",
          "@max-[650px]/header:shrink @max-[650px]/header:flex-wrap",
          "@max-[650px]/header:justify-end @max-[650px]/header:no-drag",
        )}
      >
        <OnboardAgentButton />
        <AgentSidePanelTrigger />
        <div className="flex @max-[860px]/header:hidden">
          <GitHubStarButton location="header" prompt />
        </div>
        {!user && !isLoading && (
          <>
            <Button
              variant="chrome"
              size="sm"
              className="px-3"
              onClick={() => {
                track("login_button_clicked", { location: "header" });
                // Remember where they were, so WorkOS returns them to this
                // exact URL — project segment included — rather than the
                // app's front door.
                captureAppSignInReturnPath();
                signIn(permalinkSignInOptions());
              }}
            >
              Sign in
            </Button>
            <Button
              size="sm"
              className="px-3"
              onClick={() => {
                track("sign_up_button_clicked", { location: "header" });
                // Same return as sign-in: a first-time visitor arriving on a
                // permalink creates an account rather than signing in, and
                // losing the resource on that path loses it for exactly the
                // people who have never seen the product.
                signUp(permalinkSignInOptions());
              }}
            >
              Create account
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
