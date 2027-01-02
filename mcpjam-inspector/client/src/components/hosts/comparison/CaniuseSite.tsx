import { Monitor, Moon, Sun } from "lucide-react";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@mcpjam/design-system/toggle-group";
import { CaniuseTheme, type useCaniuseTheme } from "@/lib/use-caniuse-theme";
import type { ThemeMode } from "@/types/preferences/theme";
import { useEffect, useRef, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { getScenarioHostLogo } from "@/lib/scenario-client-style";
import type { HostComparisonSubject } from "@/lib/host-config-field-schema";
import { routePaths } from "@/lib/app-navigation";
import { isCaniuseLandingHost } from "@/lib/vanity-landing-hosts";
import { useServerSupportsFeature } from "@/lib/server-capabilities";
import {
  NotifyButton,
  ReportInconsistencyDialog,
} from "./HostConfigCompareView";
import "./caniuse-site.css";

const themeOptions = [
  { value: "system", label: "System", Icon: Monitor },
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
];

export const CANIUSE_CAPABILITIES_HOME = "/capabilities/client-version";

// caniuse.dev serves Compare at its root; other hosts keep `/compare`.
export function caniuseComparePath(hostname = window.location.hostname) {
  return isCaniuseLandingHost(hostname) ? "/" : routePaths.caniuseCompare;
}

export function clientLogo(subject: HostComparisonSubject, mode: ThemeMode) {
  return getScenarioHostLogo(
    subject.hostStyle,
    subject.config.chatUiOverride,
    mode,
  );
}

export function CaniuseSite({
  theme,
  current,
  children,
}: {
  theme: ReturnType<typeof useCaniuseTheme>;
  current: "compare" | "capabilities";
  children: ReactNode;
}) {
  const publicSiteRelays = useServerSupportsFeature("public-site-relays");
  const scroller = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [pathname]);

  return (
    <div
      ref={scroller}
      className={`${theme.mode} caniuse-site flex h-full min-w-0 flex-col overflow-auto bg-background text-foreground`}
      data-page={current}
    >
      <header className="shrink-0 border-b border-border/65 bg-inherit">
        <div className="caniuse-wrap flex h-16 items-center gap-2 min-[360px]:gap-5 sm:gap-8">
          <a
            className="caniuse-brand rounded-md focus-visible:outline-2 focus-visible:outline-ring"
            href="https://www.mcpjam.com/"
            aria-label="MCPJam"
          >
            <img
              alt=""
              src="/caniuse-jar.webp"
              width="36"
              height="40"
              className="h-10 w-9 object-contain"
            />
          </a>
          <nav
            aria-label="Can I use MCP"
            className="flex h-full items-stretch gap-2 text-sm min-[360px]:gap-5 sm:gap-7"
          >
            <Link
              to={caniuseComparePath()}
              aria-current={current === "compare" ? "page" : undefined}
              className="caniuse-nav-link"
            >
              Compare
            </Link>
            <Link
              to={CANIUSE_CAPABILITIES_HOME}
              aria-current={current === "capabilities" ? "page" : undefined}
              className="caniuse-nav-link"
            >
              Capabilities
            </Link>
          </nav>
          <ToggleGroup
            type="single"
            aria-label="Theme"
            variant="outline"
            size="sm"
            className="ml-auto shrink-0"
            value={theme.preference}
            onValueChange={theme.choose}
          >
            {themeOptions.map(({ value, label, Icon }) => (
              <ToggleGroupItem
                key={value}
                value={value}
                aria-label={label}
                title={label}
                className="w-8 flex-none sm:w-auto sm:gap-1.5 sm:px-3"
              >
                <Icon aria-hidden />
                <span className="hidden sm:inline">{label}</span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </header>
      <CaniuseTheme.Provider value={theme.mode}>
        <main className="caniuse-wrap grow shrink-0 pb-10">{children}</main>
        <footer className="shrink-0 border-t border-border/65 bg-inherit text-muted-foreground">
          <div className="caniuse-wrap flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2 py-3">
            {publicSiteRelays !== false && (
              <>
                <ReportInconsistencyDialog footer />
                <NotifyButton footer />
              </>
            )}
            <a
              href="https://www.mcpjam.com/"
              aria-label="By MCPJam"
              className="ml-auto inline-flex items-center gap-1.5 rounded-sm text-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span>By</span>
              <img
                src={`/mcp_jam_${theme.mode}.png`}
                alt=""
                width="84"
                height="14"
              />
            </a>
          </div>
        </footer>
      </CaniuseTheme.Provider>
    </div>
  );
}
