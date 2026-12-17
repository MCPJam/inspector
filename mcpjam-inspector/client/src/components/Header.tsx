import { cn } from "@/lib/utils";
import { AuthUpperArea } from "./auth/auth-upper-area";
import { SidebarTrigger, useSidebar } from "./ui/sidebar";
import { useHeaderIpc } from "./ipc/use-header-ipc";
import { ActiveServerSelectorProps } from "./ActiveServerSelector";

export interface ClientBootstrapProps {
  projectId: string;
}

interface HeaderProps {
  activeServerSelectorProps?: ActiveServerSelectorProps;
  clientBootstrapProps?: ClientBootstrapProps;
}

export const Header = ({
  activeServerSelectorProps,
  clientBootstrapProps,
}: HeaderProps) => {
  const { activeIpc, dismissActiveIpc } = useHeaderIpc();
  const { isMobile } = useSidebar();

  return (
    // Production Redesign chrome (BB-127): the top bar is part of the linen
    // frame, so it stays transparent (inheriting the inset's `bg-sidebar`) and
    // borderless — the panel's rounded top edge is the only divider.
    <header className="@container/header flex shrink-0 flex-col transition-[width,height] ease-linear">
      <div
        className={cn(
          "flex h-12 shrink-0 items-center gap-2 px-4 lg:px-6 drag",
          "@max-[650px]/header:grid @max-[650px]/header:h-auto @max-[650px]/header:min-h-12",
          "@max-[650px]/header:grid-cols-[auto_minmax(0,1fr)] @max-[650px]/header:gap-y-0",
          "@max-[650px]/header:px-4",
        )}
      >
        {isMobile ? (
          <div
            className={cn(
              "flex items-center gap-1 lg:gap-2 no-drag",
              "@max-[650px]/header:col-start-1 @max-[650px]/header:row-start-1",
            )}
          >
            <SidebarTrigger className="-ml-1" aria-label="Open menu" />
          </div>
        ) : null}
        <AuthUpperArea
          activeServerSelectorProps={activeServerSelectorProps}
          clientBootstrapProps={clientBootstrapProps}
        />
      </div>
      {activeIpc && activeIpc.render({ dismiss: dismissActiveIpc })}
    </header>
  );
};
