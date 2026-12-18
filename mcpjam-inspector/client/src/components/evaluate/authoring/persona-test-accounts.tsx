import { useId, useState, type ReactNode } from "react";
import { useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { ChevronDown } from "lucide-react";
import type {
  EvalPersonaAccountChange,
  EvalPersonaAccountScope as Scope,
  PlatformEvalPersonaAccounts as Accounts,
} from "@mcpjam/sdk/platform";
import { Button } from "@mcpjam/design-system/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@mcpjam/design-system/collapsible";
import { FieldError } from "@mcpjam/design-system/field-error";
import { Label } from "@mcpjam/design-system/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import type {
  EvalSuite,
  EvalSuiteOverviewEntry,
} from "@/components/evals/types";
import { useEnvironmentLabelContext } from "@/components/project-environments/use-environment-label-context";
import { EVAL_ACCOUNT_SELECTION_FEATURE_FLAG } from "@/hooks/useEvalAccountSelectionEnabled";
import { useProjectEnvironments } from "@/hooks/useProjectEnvironments";
import { useSoftQuery } from "@/hooks/use-soft-query";
import { environmentLabelsById } from "@/lib/environment-label";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import type { Revision } from "./authoring-api";

const setAccount = makeFunctionReference<
  "mutation",
  Scope & EvalPersonaAccountChange,
  null
>("testSuiteAccountSelections:setPersonaAccount");

const placeholders = {
  Environment: "Choose an environment",
  Benchmark: "Choose a Benchmark",
  Persona: "Choose a persona",
};

function Picker({
  label,
  value,
  options,
  onChange,
}: {
  label: keyof typeof placeholders;
  value: string;
  options: { id: string; name: string }[];
  onChange: (id: string) => void;
}) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder={placeholders[label]} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              {option.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function ServerAccount({
  server,
  scope,
  canEdit,
}: {
  server: Accounts["servers"][number];
  scope: Scope;
  canEdit: boolean;
}) {
  const id = useId();
  const save = useMutation(setAccount);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const selected = server.status === "ready" ? server.selected : undefined;
  const unavailable = server.status === "unavailable";
  const change = async (connectionId: string | null) => {
    if (saving || !canEdit) return;
    setSaving(true);
    setFailed(false);
    try {
      await save({ ...scope, serverId: server.serverId, connectionId });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="min-w-0 space-y-2 py-3">
      <p className="font-medium wrap-anywhere">{server.serverName}</p>
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor={id}>
            <span className="sr-only">{server.serverName}:</span> Run as
          </Label>
          <Select
            value={selected?.connectionId ?? ""}
            disabled={saving || !server.choices.length}
            onValueChange={(value) => {
              if (
                server.choices.some((choice) => choice.connectionId === value)
              )
                void change(value);
            }}
          >
            <SelectTrigger
              id={id}
              className="min-w-0 flex-1"
              aria-invalid={failed}
              aria-describedby={failed ? id + "-error" : undefined}
            >
              <SelectValue
                placeholder={
                  server.choices.length
                    ? unavailable
                      ? "Reconnect a test account"
                      : "Choose a test account"
                    : "No test accounts available"
                }
              >
                {selected?.label}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {server.choices.map((choice) => (
                <SelectItem
                  key={choice.connectionId}
                  value={choice.connectionId}
                >
                  {choice.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {(selected || unavailable) && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => change(null)}
            >
              Clear{" "}
              <span className="sr-only">account on {server.serverName}</span>
            </Button>
          )}
        </div>
      ) : (
        <p className="wrap-anywhere">
          {selected ? `Run as ${selected.label}` : "No active test account"}
        </p>
      )}
      {unavailable && (
        <p className="text-muted-foreground">
          {canEdit && server.choices.length
            ? "The saved test account is unavailable. Choose another test account."
            : "The saved test account is unavailable. Ask a project admin to reconnect it."}
        </p>
      )}
      {saving && <p role="status">Saving account…</p>}
      <FieldError id={id + "-error"}>
        {failed &&
          "Couldn’t save the test account. Check your access and try again."}
      </FieldError>
    </div>
  );
}

export function JourneyTestAccounts({
  scope,
  name,
}: {
  scope: Scope;
  name: string;
}) {
  if (useFeatureFlagEnabled(EVAL_ACCOUNT_SELECTION_FEATURE_FLAG) === false)
    return null;
  return (
    <AccountRows key={JSON.stringify(scope)} scope={scope} review={name} />
  );
}

function AccountRows({ scope, review }: { scope: Scope; review?: string }) {
  const { data, error } = useSoftQuery<Accounts>(
    "testSuiteAccountSelections:getPersonaAccounts",
    scope,
  );
  if (error)
    return (
      <p role="alert">
        Couldn’t load test accounts. Check your Benchmark access and reload.
      </p>
    );
  if (!data) return <p role="status">Checking test accounts…</p>;
  if (!data.servers.length)
    return review ? null : (
      <p>No servers in this environment use test accounts.</p>
    );
  return (
    <div className="divide-y text-sm">
      {review && (
        <p className="pb-2 text-muted-foreground">
          Saved test accounts for {review}
        </p>
      )}
      {data.servers.map((server) => (
        <ServerAccount
          key={server.serverId}
          server={server}
          scope={scope}
          canEdit={
            data.canEdit && (review === undefined || server.status !== "ready")
          }
        />
      ))}
    </div>
  );
}

function EnvironmentAccounts({
  projectId,
  suite,
  personaId,
}: {
  projectId: string;
  suite: EvalSuite;
  personaId: string;
}) {
  const environments = useProjectEnvironments(projectId, {
    includeAdhoc: true,
  });
  const context = useEnvironmentLabelContext(projectId, environments);
  const [id, setId] = useState("");
  if (!environments) return <p role="status">Loading environments…</p>;
  const labels = environmentLabelsById(environments, context);
  const targets = environments.filter((row) =>
    suite.environmentIds?.includes(row.environmentId),
  );
  if (!targets.length)
    return <p>Add an environment to this Benchmark to choose test accounts.</p>;
  const target = targets.find((row) => row.environmentId === id);
  return (
    <>
      <Picker
        label="Environment"
        value={target?.environmentId ?? ""}
        onChange={setId}
        options={targets.map(({ environmentId }) => ({
          id: environmentId,
          name: labels.get(environmentId) ?? "Unnamed environment",
        }))}
      />
      {target && (
        <AccountRows
          key={target.environmentId}
          scope={{
            projectId,
            suiteId: suite._id,
            personaId,
            environmentId: target.environmentId,
          }}
        />
      )}
    </>
  );
}

function TestAccounts({ children }: { children: ReactNode }) {
  if (useFeatureFlagEnabled(EVAL_ACCOUNT_SELECTION_FEATURE_FLAG) === false)
    return null;
  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="group -ml-2">
          Test accounts{" "}
          <ChevronDown className="group-data-[state=open]:rotate-180" />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="max-w-xl space-y-3 py-3 text-sm">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

type ProfileScope = { projectId: string; personaId: string };
function BenchmarkPicker({ projectId, personaId }: ProfileScope) {
  const [id, setId] = useState("");
  const { data, error } = useSoftQuery<EvalSuiteOverviewEntry[]>(
    "testSuites:getTestSuitesOverview",
    { projectId },
  );
  if (error)
    return (
      <p role="alert">
        Couldn’t load Benchmarks. Check your project access and reload.
      </p>
    );
  if (!data) return <p role="status">Loading Benchmarks…</p>;
  const suites = data
    .map(({ suite }) => suite)
    .filter((suite) => suite.projectId === projectId);
  if (!suites.length) return <p>Create a Benchmark to choose test accounts.</p>;
  const suite = suites.find((item) => item._id === id);
  return (
    <>
      <Picker
        label="Benchmark"
        value={suite?._id ?? ""}
        options={suites.map((item) => ({ id: item._id, name: item.name }))}
        onChange={setId}
      />
      {suite && (
        <EnvironmentAccounts
          key={suite._id}
          projectId={projectId}
          suite={suite}
          personaId={personaId}
        />
      )}
    </>
  );
}

export function PersonaTestAccounts(props: ProfileScope) {
  return (
    <TestAccounts>
      <BenchmarkPicker key={props.personaId} {...props} />
    </TestAccounts>
  );
}

export function BenchmarkTestAccounts({
  projectId,
  suite,
  personas,
}: {
  projectId: string;
  suite: EvalSuite;
  personas: Revision["persona"][];
}) {
  const [id, setId] = useState("");
  const names = new Map(
    personas.map((persona) => [persona.personaRefId, persona.name]),
  );
  if (!names.size || suite.projectId !== projectId) return null;
  return (
    <TestAccounts>
      <Picker
        label="Persona"
        value={names.has(id) ? id : ""}
        options={Array.from(names, ([id, name]) => ({ id, name }))}
        onChange={setId}
      />
      {names.has(id) && (
        <EnvironmentAccounts
          key={id}
          projectId={projectId}
          suite={suite}
          personaId={id}
        />
      )}
    </TestAccounts>
  );
}
