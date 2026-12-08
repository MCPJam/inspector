import { useId, useRef, useState, type ReactNode } from "react";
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

export interface ProjectLinkTarget {
  projectId: string | null | undefined;
  resourceName: string;
  path: string;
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
  return { projectName, electron };
}

export function useCanShareProject(projectId: ProjectLinkTarget["projectId"]) {
  return useShareableProject(projectId) !== null;
}

export function useProjectLink(target: ProjectLinkTarget | null) {
  const project = useShareableProject(target?.projectId);
  if (!project || !target) return null;
  const { projectId, path, resourceName } = target;
  const url = buildProjectShareUrl({
    projectId,
    path,
    origin: window.location.origin,
    hosted: HOSTED_MODE,
    electron: project.electron,
    signedIn: true,
  });
  return url ? { url, resourceName, projectName: project.projectName } : null;
}

type ProjectLink = NonNullable<ReturnType<typeof useProjectLink>>;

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
  const audienceId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const interactedOutside = useRef(false);

  return (
    <PopoverContent
      align="end"
      sideOffset={8}
      className="grid max-h-[var(--radix-popover-content-available-height)] w-[min(25rem,calc(100vw-1.5rem))] gap-4 overflow-y-auto p-4"
      aria-labelledby={headingId}
      aria-describedby={audienceId}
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
      <div className="min-w-0 space-y-1">
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="break-words text-base font-semibold leading-snug outline-none"
        >
          Share {link.resourceName}
        </h2>
        <p id={audienceId} className="text-sm text-muted-foreground">
          {link.projectName} members can open this link.
        </p>
      </div>
      <LinkCopy key={open ? link.url : "closed"} url={link.url} />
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
