import {
  planEvalBenchmarkSchema,
  type PlatformBenchmarkPlan,
} from "@mcpjam/sdk/platform";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@mcpjam/design-system/collapsible";
import { ChevronDown } from "lucide-react";

type SkillScope = NonNullable<PlatformBenchmarkPlan["skillScope"]>;

export function skillScopeWarning(scope?: SkillScope) {
  // Older requests omit the scope. An unknown listing must never look empty.
  if (scope === undefined) return;
  if (scope?.version !== 1)
    return "Couldn't verify the skill settings. Reload Inspector and request a new plan.";
  if (!planEvalBenchmarkSchema.shape.skillScope.safeParse(scope).success)
    return `Couldn't verify the full skill list for ${scope.serverId || "this server"}. Check the connection and request a new plan.`;
}

export function BenchmarkSkillReview({
  scope,
  stale,
}: {
  scope: SkillScope;
  stale: boolean;
}) {
  const excluded = new Set(scope.excludedUris);
  return (
    <section
      aria-label="Journey skills"
      className="space-y-2 text-sm wrap-anywhere"
    >
      <h2 className="text-base font-medium">
        {stale ? "Previously reviewed Journey skills" : "Journey skills"}
      </h2>
      <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[auto_minmax(0,1fr)]">
        <dt>Server</dt>
        <dd className="font-code">{scope.serverId}</dd>
        <dt>Environment</dt>
        <dd className="font-code">{scope.environmentId}</dd>
        <dt>Account</dt>
        <dd className="font-code">{scope.accountRef}</dd>
        {scope.excludedUris.length > 0 && (
          <>
            <dt>Excluded URIs</dt>
            <dd>
              {scope.excludedUris.map((uri) => (
                <p key={uri} className="font-code">
                  {uri}
                </p>
              ))}
            </dd>
          </>
        )}
      </dl>
      {!scope.skills.length ? (
        <p>The server listed no skills.</p>
      ) : (
        <>
          <ul className="divide-y rounded-lg border">
            {scope.skills.map((skill) => (
              <li key={skill.uri} className="px-3 py-2">
                <SkillDetails
                  skill={skill}
                  excluded={
                    excluded.has(skill.uri) ||
                    skill.files.some((file) => excluded.has(file.uri))
                  }
                />
              </li>
            ))}
          </ul>
          <p className="text-xs">
            Skill files load only when the evaluated agent requests them during
            a run.
          </p>
        </>
      )}
    </section>
  );
}

function SkillDetails({
  skill,
  excluded,
}: {
  skill: SkillScope["skills"][number];
  excluded: boolean;
}) {
  return (
    <Collapsible>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 basis-56 space-y-1">
          <h3 className="font-code text-xs font-medium">{skill.uri}</h3>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {excluded && <Badge tone="neutral">Excluded</Badge>}
            <span>
              Manifest <code>{skill.manifestDigest.slice(0, 12)}</code>
            </span>
            <span>
              Metadata <code>{skill.metadataDigest.slice(0, 12)}</code>
            </span>
          </div>
        </div>
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="group"
            aria-label={`File details for ${skill.uri}`}
          >
            File details
            <ChevronDown
              aria-hidden="true"
              className="group-data-[state=open]:rotate-180"
            />
          </Button>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <dl className="mt-3 space-y-2 text-xs">
          <div>
            <dt>Manifest digest</dt>
            <dd className="font-code">{skill.manifestDigest}</dd>
          </div>
          <div>
            <dt>Metadata digest</dt>
            <dd className="font-code">{skill.metadataDigest}</dd>
          </div>
          {skill.files.map((file) => (
            <div key={file.uri}>
              <dt className="flex flex-wrap items-baseline gap-x-2">
                <code>{file.uri}</code>
                {file.size != null && (
                  <span>
                    {file.size === 1 ? "1 byte" : `${file.size} bytes`}
                  </span>
                )}
              </dt>
              <dd className="font-code">{file.digest}</dd>
            </div>
          ))}
        </dl>
      </CollapsibleContent>
    </Collapsible>
  );
}
