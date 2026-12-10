/** Starts a report: the server it evaluates, the product's name and its website. */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { FieldError } from "@mcpjam/design-system/field-error";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import type { RemoteServer } from "@/hooks/useProjects";
import { useAppNavigate } from "@/lib/app-navigation";
import { ErrorCard } from "@/components/ui/error-card";
import { createReport } from "./report-api";
import { reportWriteFailure, type ReportWriteFailure } from "./report-errors";
import { normalizeWebAddress } from "./report-format";

type Errors = { server?: string; productName?: string; website?: string };

export function NewReportDialog({
  open,
  onOpenChange,
  projectId,
  servers,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  servers: RemoteServer[] | undefined;
}) {
  const navigate = useAppNavigate();
  const [serverId, setServerId] = useState("");
  const [productName, setProductName] = useState("");
  const [website, setWebsite] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<ReportWriteFailure>();
  const [starting, setStarting] = useState(false);
  // The list gives the dialog a new key each time it opens, so each opening
  // has one key: a submit repeated after a lost answer returns the same report.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  // One server needs no choosing.
  const chosenId = serverId || (servers?.length === 1 ? servers[0]._id : "");
  const server = servers?.find((candidate) => candidate._id === chosenId);
  const noServers = servers !== undefined && servers.length === 0;

  const submit = async () => {
    const url = normalizeWebAddress(website);
    const next: Errors = {
      server: server ? undefined : "Choose the server to evaluate.",
      productName: productName.trim() ? undefined : "Enter the product's name.",
      website: url
        ? undefined
        : website.trim()
          ? "Enter a web address, such as https://example.com."
          : "Enter the product's website.",
    };
    setErrors(next);
    if (next.server || next.productName || next.website || !url) return;
    setStarting(true);
    setFailure(undefined);
    try {
      const { reportId } = await createReport(projectId, {
        serverId: chosenId,
        productName: productName.trim(),
        website: url,
        idempotencyKey,
      });
      onOpenChange(false);
      navigate(`/reports/${reportId}`);
    } catch (error) {
      setFailure(reportWriteFailure("Couldn't start the report", error));
      setStarting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !starting && onOpenChange(next)}
    >
      <DialogContent className="sm:max-w-lg" data-testid="new-report-dialog">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          noValidate
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>New report</DialogTitle>
            <DialogDescription>
              MCPJam reads the product's website, drafts personas and goals,
              then runs a swarm and a conformance run. You review the work at
              three checkpoints.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label
              htmlFor="report-server"
              className={errors.server ? "text-destructive" : undefined}
            >
              Server
            </Label>
            <Select
              value={chosenId}
              onValueChange={setServerId}
              disabled={starting || noServers}
            >
              <SelectTrigger
                id="report-server"
                className="w-full"
                aria-invalid={Boolean(errors.server)}
                aria-describedby={
                  errors.server ? "report-server-error" : undefined
                }
              >
                <SelectValue
                  placeholder={
                    servers === undefined
                      ? "Loading servers"
                      : "Choose a server"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {(servers ?? []).map((candidate) => (
                  <SelectItem key={candidate._id} value={candidate._id}>
                    {candidate.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {noServers ? (
              <p className="text-xs text-muted-foreground">
                This project has no servers. Add one in Servers, then start a
                report.
              </p>
            ) : server?.url ? (
              <p className="break-all font-mono text-xs text-muted-foreground">
                {server.url}
              </p>
            ) : null}
            <FieldError id="report-server-error">{errors.server}</FieldError>
          </div>
          <div className="space-y-2">
            <Label
              htmlFor="report-product"
              className={errors.productName ? "text-destructive" : undefined}
            >
              Product name
            </Label>
            <Input
              id="report-product"
              value={productName}
              onChange={(event) => setProductName(event.target.value)}
              disabled={starting}
              aria-invalid={Boolean(errors.productName)}
              aria-describedby={
                errors.productName
                  ? "report-product-error"
                  : "report-product-hint"
              }
            />
            {errors.productName ? (
              <FieldError id="report-product-error">
                {errors.productName}
              </FieldError>
            ) : (
              <p
                id="report-product-hint"
                className="text-xs text-muted-foreground"
              >
                The search looks for this name.
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label
              htmlFor="report-website"
              className={errors.website ? "text-destructive" : undefined}
            >
              Product website
            </Label>
            <Input
              id="report-website"
              value={website}
              inputMode="url"
              placeholder="https://"
              onChange={(event) => setWebsite(event.target.value)}
              disabled={starting}
              aria-invalid={Boolean(errors.website)}
              aria-describedby={
                errors.website ? "report-website-error" : "report-website-hint"
              }
            />
            {errors.website ? (
              <FieldError id="report-website-error">
                {errors.website}
              </FieldError>
            ) : (
              <p
                id="report-website-hint"
                className="text-xs text-muted-foreground"
              >
                The search reads this site's own pages for up to 15 seconds.
              </p>
            )}
          </div>
          {failure ? (
            <ErrorCard
              error={failure.error}
              onRetry={failure.retryable ? () => void submit() : undefined}
            />
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={starting}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={starting || noServers}
              data-testid="start-report"
            >
              {starting ? (
                <Loader2
                  className="size-4 animate-spin motion-reduce:animate-none"
                  aria-hidden
                />
              ) : null}
              {starting ? "Starting" : "Start report"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
