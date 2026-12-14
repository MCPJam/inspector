import { useId, useRef, useState, type ReactNode, type Ref } from "react";
import { Check, Ellipsis, Link2, Share2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
import { Input } from "@mcpjam/design-system/input";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import { useAppRouteContext } from "@/lib/app-route-context";
import { copyToClipboard } from "@/lib/clipboard";
import { HOSTED_MODE } from "@/lib/config";
import { buildProjectShareUrl } from "@/lib/project-share-link";
import { isProjectIdShape } from "@/lib/project-route";
import { routePaths } from "@/lib/app-navigation";
import type { Project } from "@/state/app-types";

export interface ProjectLinkTarget {
  projectId: string | null | undefined;
  resourceName: string;
  resourceType:
    | "project"
    | "eval suite"
    | "eval run"
    | "eval result"
    | "eval iteration"
    | "swarm run"
    | "swarm session";
  path: string;
}

export interface ProjectLink {
  url: string;
  projectName: string;
  resourceName: string;
  resourceType: ProjectLinkTarget["resourceType"];
}

function useShareableProject(projectId: ProjectLinkTarget["projectId"]) {
  const context = useAppRouteContext();
  const project = context?.activeProject;
  const projectName: unknown = project?.name;
  const electron = window.isElectron === true;
  if (
    !context?.isAuthenticated ||
    !context.workOsUser ||
    (!HOSTED_MODE && !electron) ||
    !isProjectIdShape(projectId) ||
    project?.sharedProjectId !== projectId ||
    typeof projectName !== "string"
  ) {
    return null;
  }
  return projectName;
}

export function useCanShareProject(projectId: ProjectLinkTarget["projectId"]) {
  return useShareableProject(projectId) !== null;
}

export function useProjectLink(target: ProjectLinkTarget | null) {
  const projectName = useShareableProject(target?.projectId);
  return projectName !== null && target
    ? resolveProjectLink(target, projectName, true)
    : null;
}

export function getProjectHomeLink(
  project: Pick<Project, "name" | "sharedProjectId">,
  signedIn: boolean,
) {
  return resolveProjectLink(
    {
      projectId: project.sharedProjectId,
      resourceName: project.name,
      resourceType: "project",
      path: routePaths.home,
    },
    project.name,
    signedIn,
  );
}

function resolveProjectLink(
  { projectId, path, resourceName, resourceType }: ProjectLinkTarget,
  projectName: string,
  signedIn: boolean,
): ProjectLink | null {
  const url = buildProjectShareUrl({
    projectId,
    path,
    origin: window.location.origin,
    hosted: HOSTED_MODE,
    electron: window.isElectron === true,
    signedIn,
  });
  return url ? { url, resourceName, resourceType, projectName } : null;
}

function LinkCopy({ url }: { url: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);

  async function copy(button: HTMLButtonElement) {
    if (await copyToClipboard(url)) {
      setFeedback("copied");
      if (document.activeElement === document.body) button.focus();
      return;
    }
    setFeedback("failed");
    input.current?.focus();
    input.current?.select();
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Input
        ref={input}
        aria-label="Link to share"
        value={url}
        readOnly
        onFocus={(event) => event.currentTarget.select()}
        className="h-8 min-w-0 flex-1 basis-36 font-mono text-xs md:text-xs"
      />
      <Button
        type="button"
        variant="default"
        size="sm"
        onClick={(event) => void copy(event.currentTarget)}
      >
        {feedback === "copied" ? <Check aria-hidden /> : <Link2 aria-hidden />}
        {feedback === "copied"
          ? "Link copied"
          : feedback === "failed"
            ? "Retry copy"
            : "Copy link"}
      </Button>
      <span role="status" className="sr-only">
        {feedback === "copied"
          ? "Link copied"
          : feedback === "failed"
            ? "Couldn't copy the project link. Try again."
            : ""}
      </span>
    </div>
  );
}

export function ProjectLinkPane({
  link,
  headingId,
  headingRef,
}: {
  link: ProjectLink;
  headingId: string;
  headingRef: Ref<HTMLHeadingElement>;
}) {
  return (
    <>
      <div className="min-w-0 space-y-1">
        <h2
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="text-base font-semibold leading-snug outline-none"
        >
          Share {link.resourceType}
        </h2>
        <p id={`${headingId}-resource`} className="break-words text-sm font-medium">
          {link.resourceName}
        </p>
      </div>
      <div className="grid min-w-0 gap-2">
        <p className="break-words text-sm text-muted-foreground">
          {link.resourceType === "project" ? "Project" : link.projectName} members
          can open this link.
        </p>
        <LinkCopy key={link.url} url={link.url} />
      </div>
    </>
  );
}

function ProjectLinkPopover({
  link,
  open,
  restoreFocus,
}: {
  link: ProjectLink;
  open: boolean;
  restoreFocus?: () => void;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const interactedOutside = useRef(false);

  return (
    <PopoverContent
      align="end"
      sideOffset={8}
      className="grid max-h-[var(--radix-popover-content-available-height)] w-[min(25rem,calc(100vw-1.5rem))] gap-4 overflow-y-auto p-4"
      aria-labelledby={headingId}
      aria-describedby={`${headingId}-resource`}
      onClick={(event) => event.stopPropagation()}
      onInteractOutside={() => {
        interactedOutside.current = true;
      }}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        heading.current?.focus();
      }}
      onCloseAutoFocus={
        restoreFocus
          ? (event) => {
              event.preventDefault();
              if (!interactedOutside.current) restoreFocus();
              interactedOutside.current = false;
            }
          : undefined
      }
    >
      <ProjectLinkPane
        key={open ? link.url : "closed"}
        link={link}
        headingId={headingId}
        headingRef={heading}
      />
    </PopoverContent>
  );
}

export function ProjectLinkShareButton({
  target,
  testId,
}: {
  target: ProjectLinkTarget;
  testId?: string;
}) {
  const link = useProjectLink(target);
  return link ? <ProjectLinkButton link={link} testId={testId} /> : null;
}

function ProjectLinkButton({
  link,
  testId,
  iconOnly = false,
}: {
  link: ProjectLink;
  testId?: string;
  iconOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant={iconOnly ? "ghost" : "outline"}
          size={iconOnly ? "icon" : "sm"}
          className={iconOnly ? "size-8" : "h-8 gap-1.5 rounded-lg"}
          aria-label={iconOnly ? `Share ${link.resourceName}` : undefined}
          onClick={iconOnly ? (event) => event.stopPropagation() : undefined}
          data-testid={testId}
        >
          <Share2 className="size-3.5" aria-hidden />
          {!iconOnly && "Share"}
        </Button>
      </PopoverTrigger>
      <ProjectLinkPopover link={link} open={open} />
    </Popover>
  );
}

export function ProjectLinkRowActions({
  target,
  actionsLabel,
  modal = true,
  children,
}: {
  target: ProjectLinkTarget | null;
  actionsLabel?: string;
  modal?: boolean;
  children?: ReactNode;
}) {
  const link = useProjectLink(target);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const openingShare = useRef(false);
  if (!children)
    return link ? <ProjectLinkButton link={link} iconOnly /> : null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <span
          className="inline-flex"
          onClick={(event) => event.stopPropagation()}
        >
          <DropdownMenu modal={modal}>
            <DropdownMenuTrigger asChild>
              <Button
                ref={trigger}
                type="button"
                size="icon"
                variant="ghost"
                className="size-8"
                aria-label={
                  actionsLabel ??
                  (target ? `Actions for ${target.resourceName}` : "Actions")
                }
              >
                <Ellipsis className="size-4" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              onCloseAutoFocus={(event) => {
                if (!openingShare.current) return;
                // Let the menu release its focus trap before opening Share.
                event.preventDefault();
                openingShare.current = false;
                setOpen(true);
              }}
            >
              {link && (
                <DropdownMenuItem
                  onSelect={() => {
                    openingShare.current = true;
                  }}
                >
                  <Share2 aria-hidden />
                  Share
                </DropdownMenuItem>
              )}
              {children}
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </PopoverAnchor>
      {link && (
        <ProjectLinkPopover
          link={link}
          open={open}
          restoreFocus={() => trigger.current?.focus()}
        />
      )}
    </Popover>
  );
}
