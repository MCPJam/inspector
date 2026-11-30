import { useState, type ChangeEvent } from "react";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import { Textarea } from "@mcpjam/design-system/textarea";
import { publishingPackGaps } from "@mcpjam/sdk/browser";
import { packStatus } from "./PublishingPackEvidence";
import type {
  PublishingPackCase,
  PublishingPackDraft,
  PublishingPackListing,
} from "@mcpjam/sdk/browser";

export type PackIcon = { filename: string; base64: string };
type Field = Exclude<keyof PublishingPackListing, "countries" | "iconPath">;
const listingFields: {
  key: Field;
  label: string;
  long?: boolean;
  chatgpt?: boolean;
}[] = [
  { key: "displayName", label: "Listing name" },
  { key: "subtitle", label: "Short description" },
  { key: "description", label: "Description", long: true },
  { key: "version", label: "Plugin release version", chatgpt: true },
  { key: "releaseNotes", label: "Release notes", long: true, chatgpt: true },
  { key: "publisher", label: "Publisher" },
  { key: "websiteUrl", label: "Website URL" },
  { key: "supportUrl", label: "Support URL" },
  { key: "privacyUrl", label: "Privacy policy URL" },
  { key: "termsUrl", label: "Terms URL" },
  {
    key: "demoUrl",
    label: "Reviewer-accessible walkthrough URL",
    chatgpt: true,
  },
  { key: "reviewerInstructions", label: "Reviewer instructions", long: true },
];

async function readPackIcon(file: File): Promise<PackIcon> {
  if (file.size > 1024 * 1024 || !file.name.toLowerCase().endsWith(".png")) {
    throw new Error("Choose a PNG icon of 1 MiB or less.");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const png = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!png.every((byte, index) => bytes[index] === byte)) {
    throw new Error("The selected file is not a PNG image. Choose a PNG icon.");
  }
  const chunks: string[] = [];
  for (let start = 0; start < bytes.length; start += 16_384) {
    chunks.push(String.fromCharCode(...bytes.subarray(start, start + 16_384)));
  }
  return { filename: file.name, base64: btoa(chunks.join("")) };
}

export function PackListingFields({
  draft,
  onEdit,
  onIcon,
  onError,
}: {
  draft: PublishingPackDraft;
  onEdit: (change: Partial<PublishingPackListing>) => void;
  onIcon: (icon: PackIcon) => void;
  onError: (message: string) => void;
}) {
  const [countriesText, setCountriesText] = useState(
    draft.listing.countries.join(", "),
  );
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {listingFields
        .filter((field) => !field.chatgpt || draft.directory === "openai")
        .map(({ key, label, long }) => {
          const id = `pack-field-${key}`;
          const attributes = {
            id,
            value: draft.listing[key],
            onChange: (
              event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
            ) => onEdit({ [key]: event.target.value }),
          };
          return (
            <div
              key={key}
              className={long ? "space-y-1.5 sm:col-span-2" : "space-y-1.5"}
            >
              <Label htmlFor={id}>
                {draft.directory === "claude" && key === "supportUrl" ? "Support URL or email" : label}
              </Label>
              {long ? (
                <Textarea {...attributes} rows={3} />
              ) : (
                <Input {...attributes} />
              )}
            </div>
          );
        })}
      <div className="space-y-1.5">
        <Label htmlFor="pack-countries">Countries</Label>
        <Input
          id="pack-countries"
          placeholder="US, CA, GB"
          value={countriesText}
          onChange={(event) => setCountriesText(event.target.value)}
          onBlur={(event) => {
            const countries = event.target.value
              .split(",")
              .map((s) => s.trim().toUpperCase())
              .filter(Boolean);
            if (countries.join() !== draft.listing.countries.join())
              onEdit({ countries });
          }}
        />
        {draft.directory === "openai" && (
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0"
            onClick={() => {
              setCountriesText("");
              onEdit({ countries: [] });
            }}
          >
            {draft.listing.countries.length === 0 &&
            (draft.editedFields.includes("countries") ||
              draft.plugin?.listing.countries)
              ? "Worldwide availability confirmed"
              : "Confirm worldwide availability"}
          </Button>
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pack-icon">Listing icon</Label>
        <Input
          id="pack-icon"
          type="file"
          accept="image/png,.png"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            try {
              onIcon(await readPackIcon(file));
            } catch (error) {
              onError(
                error instanceof Error
                  ? error.message
                  : "Could not read the icon. Choose it again.",
              );
            }
          }}
        />
        {draft.listing.iconPath && (
          <p className="text-xs text-muted-foreground">
            {draft.listing.iconPath}
          </p>
        )}
      </div>
    </div>
  );
}

export function PackCases({
  draft,
  onEdit,
}: {
  draft: PublishingPackDraft;
  onEdit: (cases: PublishingPackCase[]) => void;
}) {
  const change = (id: string, patch: Partial<PublishingPackCase>) =>
    onEdit(
      draft.cases.map((entry) =>
        entry.id === id ? { ...entry, ...patch } : entry,
      ),
    );
  const initialChatGpt =
    draft.directory === "openai" && draft.submissionMode !== "update";
  const coverage = initialChatGpt
    ? publishingPackGaps(draft).filter(
        (gap) => gap.id === "cases.positive" || gap.id === "cases.negative",
      )
    : [];
  return (
    <div className="space-y-3">
      {initialChatGpt && (
        <p className="text-sm">
          {coverage.length
            ? coverage.map((gap) => gap.observation).join(" ")
            : "All five positive and three negative cases are complete for initial review."}
        </p>
      )}
      {draft.cases.map((entry, index) => {
        const result = draft.evidence.caseResults?.find(
          (item) => item.caseId === entry.id,
        );
        const status = result ? packStatus[result.status] : "Draft";
        return (
          <details
            key={entry.id}
            className="rounded-md border border-border p-3"
          >
            <summary className="cursor-pointer text-sm font-medium">
              {entry.description || `Case ${index + 1}`}{" "}
              <span className="text-muted-foreground">· {status}</span>
            </summary>
            <div className="mt-3 grid gap-3">
              <label className="space-y-1 text-sm">
                Case type
                <select
                  className="ml-2 rounded border bg-background p-1"
                  value={entry.kind}
                  onChange={(e) =>
                    change(entry.id, {
                      kind:
                        e.target.value === "negative" ? "negative" : "positive",
                    })
                  }
                >
                  <option value="positive">Positive</option>
                  <option value="negative">Negative</option>
                </select>
              </label>
              {(
                [
                  ["description", "Description"],
                  ["prompt", "Reviewer prompt"],
                  ["expected", "Expected result"],
                ] as const
              ).map(([key, label]) => (
                <div key={key} className="space-y-1">
                  <Label htmlFor={`pack-${entry.id}-${key}`}>{label}</Label>
                  <Textarea
                    id={`pack-${entry.id}-${key}`}
                    rows={2}
                    value={entry[key]}
                    onChange={(e) =>
                      change(entry.id, { [key]: e.target.value })
                    }
                  />
                </div>
              ))}
              <label className="space-y-1 text-sm">
                Expected tools
                <Input
                  defaultValue={entry.tools.join(", ")}
                  onBlur={(event) => {
                    const tools = event.target.value
                      .split(",")
                      .map((name) => name.trim())
                      .filter(Boolean);
                    if (tools.join() !== entry.tools.join())
                      change(entry.id, { tools });
                  }}
                />
              </label>
              {result && (
                <p className="text-xs">
                  {result.observation} · Run {result.runId}
                </p>
              )}
              {result?.status === "unverified" && (
                <p className="text-xs">Open the reviewer run to see where it stopped, then rerun this case.</p>
              )}
              <Button
                variant="outline"
                size="sm"
                className="justify-self-start"
                onClick={() =>
                  onEdit(draft.cases.filter((item) => item.id !== entry.id))
                }
              >
                Remove case
              </Button>
            </div>
          </details>
        );
      })}
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          onEdit([
            ...draft.cases,
            {
              id: crypto.randomUUID(),
              kind: "positive",
              description: "",
              prompt: "",
              expected: "",
              tools: [],
            },
          ])
        }
      >
        Add reviewer case
      </Button>
    </div>
  );
}
