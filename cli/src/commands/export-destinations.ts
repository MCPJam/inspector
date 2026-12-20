/**
 * `mcpjam cloud export-destinations`: an organization's own bucket (S3 or an
 * S3-compatible store, Google Cloud Storage, or Azure Blob) that
 * `cloud sessions export --destination <id>` writes into.
 *
 * Credentials come only from `--credentials-file <path>` or
 * `--credentials-env <NAME>`, as JSON: `{"accessKeyId": "…",
 * "secretAccessKey": "…"}` for S3 and GCS, `{"sasToken": "…"}` for Azure. No
 * flag takes a credential value, so none lands in shell history or `ps`.
 * Nothing here prints one either: reads carry a hint, and an error says what
 * is wrong with the file or variable, never what is in it.
 */
import { readFileSync } from "node:fs";
import { Option, type Command } from "commander";
import {
  createExportDestinationOperation,
  deleteExportDestinationOperation,
  getExportDestinationOperation,
  listExportDestinationsOperation,
  testExportDestinationOperation,
  updateExportDestinationOperation,
  type PlatformExportDestinationCredentials,
  type PlatformExportDestinationProvider,
} from "@mcpjam/sdk/platform";
import { setProcessExitCode, usageError, writeResult } from "../lib/output.js";
import {
  platformOptionsOf,
  runPlatformOperation,
  type PlatformOperationContext,
  type PlatformOptions,
} from "../lib/platform-command.js";
import { getGlobalOptions } from "../lib/server-config.js";

type OrgOptions = PlatformOptions & { org: string };
type OneOptions = OrgOptions & { destination: string };
type CredentialOptions = { credentialsFile?: string; credentialsEnv?: string };
type CreateOptions = OrgOptions &
  CredentialOptions & {
    name: string;
    provider: PlatformExportDestinationProvider;
    bucket?: string;
    region?: string;
    endpoint?: string;
    accountName?: string;
    container?: string;
    prefix?: string;
    disabled?: boolean;
  };
type UpdateOptions = OneOptions &
  CredentialOptions & {
    name?: string;
    prefix?: string;
    enable?: boolean;
    disable?: boolean;
  };

const CREDENTIAL_KEYS: ReadonlySet<string> = new Set([
  "accessKeyId",
  "secretAccessKey",
  "sasToken",
]);
const SHAPE =
  'a JSON object: {"accessKeyId", "secretAccessKey"} for S3 and GCS, or {"sasToken"} for Azure';

/** The credentials the caller pointed at, or undefined when none. */
export function readCredentials(
  options: CredentialOptions,
): PlatformExportDestinationCredentials | undefined {
  const { credentialsFile: file, credentialsEnv: variable } = options;
  if (file !== undefined && variable !== undefined) {
    throw usageError("Pass --credentials-file or --credentials-env, not both.");
  }
  let raw: string | undefined;
  if (file !== undefined) {
    try {
      raw = readFileSync(file, "utf8");
    } catch {
      throw usageError(
        `Could not read ${file}. Check the --credentials-file path and its permissions.`,
      );
    }
  } else if (variable !== undefined) {
    raw = process.env[variable];
    if (!raw) throw usageError(`Set ${variable} to ${SHAPE}.`);
  } else {
    return undefined;
  }
  const source = file ?? variable;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // JSON.parse's own message quotes the input, so it is never passed on.
    throw usageError(`${source} is not valid JSON. It must hold ${SHAPE}.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw usageError(`${source} must hold ${SHAPE}.`);
  }
  const credentials: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!CREDENTIAL_KEYS.has(key) || typeof value !== "string") {
      throw usageError(
        `${source} may hold only accessKeyId, secretAccessKey and sasToken, as strings.`,
      );
    }
    credentials[key] = value;
  }
  return credentials;
}

function addCredentialOptions(command: Command): Command {
  return command
    .option(
      "--credentials-file <path>",
      `A file holding the bucket credentials as ${SHAPE}`,
    )
    .option(
      "--credentials-env <NAME>",
      "An environment variable holding the same JSON",
    );
}

export function registerExportDestinationsCommands(cloud: Command): void {
  const group = cloud
    .command("export-destinations")
    .description(
      "Manage the buckets your organization's session exports can be written into: S3 or an S3-compatible store, Google Cloud Storage, or Azure Blob. Credentials come from a file or an environment variable, and no command prints them.",
    );
  const run = async <T>(
    command: Command,
    org: string,
    execute: (context: PlatformOperationContext) => Promise<T>,
    onResult?: (result: T) => void,
  ): Promise<void> => {
    const globalOptions = getGlobalOptions(command);
    const result = await runPlatformOperation(
      platformOptionsOf(command),
      globalOptions.timeout,
      execute,
      {
        cloudScope: { kind: "organization", organization: org },
        quiet: globalOptions.quiet,
      },
    );
    writeResult(result, globalOptions.format);
    onResult?.(result);
  };
  const withOrg = (name: string, description: string) =>
    group
      .command(name)
      .description(description)
      .requiredOption(
        "--org <id>",
        "Organization ID, from `cloud organizations list`",
      );
  const withOne = (name: string, description: string) =>
    withOrg(name, description).requiredOption(
      "--destination <id>",
      "Export destination ID, from `cloud export-destinations list`",
    );
  const one = (options: OneOptions) => ({
    organization: options.org,
    destination: options.destination,
  });

  withOrg(
    "list",
    "List the organization's export destinations, with a hint of each one's credentials, never the credentials.",
  ).action((options: OrgOptions, command: Command) =>
    run(command, options.org, ({ client, signal }) =>
      listExportDestinationsOperation.execute(
        { organization: options.org },
        { client, signal },
      ),
    ),
  );

  withOne("get", "Show one export destination.").action(
    (options: OneOptions, command: Command) =>
      run(command, options.org, ({ client, signal }) =>
        getExportDestinationOperation.execute(one(options), { client, signal }),
      ),
  );

  addCredentialOptions(
    withOrg(
      "create",
      "Add an export destination. Needs an organization admin. Then run `test` to check the bucket accepts writes.",
    ),
  )
    .requiredOption("--name <name>", "A label of 1 to 80 characters")
    .addOption(
      new Option("--provider <provider>", "Where the bucket lives")
        .choices(["s3", "gcs", "azure_blob"])
        .makeOptionMandatory(),
    )
    .option("--bucket <bucket>", "S3 or GCS bucket name")
    .option("--region <region>", "S3 region, such as us-east-1")
    .option(
      "--endpoint <url>",
      "Public https endpoint of an S3-compatible store",
    )
    .option("--account-name <name>", "Azure storage account name")
    .option("--container <name>", "Azure container name")
    .option("--prefix <path>", "The path object keys start with")
    .option("--disabled", "Create it switched off")
    .action((options: CreateOptions, command: Command) => {
      const credentials = readCredentials(options);
      if (!credentials) {
        throw usageError(
          "Pass --credentials-file or --credentials-env with the bucket's credentials.",
        );
      }
      const { org, name, provider, bucket, region, endpoint } = options;
      const { accountName, container, prefix } = options;
      const input = {
        organization: org,
        name,
        provider,
        bucket,
        region,
        endpoint,
        accountName,
        container,
        prefix,
        credentials,
        ...(options.disabled ? { enabled: false } : {}),
      };
      return run(command, org, ({ client, signal }) =>
        createExportDestinationOperation.execute(input, { client, signal }),
      );
    });

  addCredentialOptions(
    withOne(
      "update",
      "Rename an export destination, change its prefix, switch it on or off, or replace its credentials. Switching it off works even without the export destinations feature.",
    ),
  )
    .option("--name <name>", "A new label")
    .option("--prefix <path>", "A new path for object keys")
    .option("--enable", "Switch it on")
    .addOption(new Option("--disable", "Switch it off").conflicts("enable"))
    .action((options: UpdateOptions, command: Command) => {
      const credentials = readCredentials(options);
      const enabled = options.enable
        ? true
        : options.disable
          ? false
          : undefined;
      const changes = {
        ...(options.name !== undefined ? { name: options.name } : {}),
        ...(options.prefix !== undefined ? { prefix: options.prefix } : {}),
        ...(enabled !== undefined ? { enabled } : {}),
        ...(credentials ? { credentials } : {}),
      };
      if (Object.keys(changes).length === 0) {
        throw usageError(
          "Nothing to change. Pass --name, --prefix, --enable, --disable or new credentials.",
        );
      }
      return run(command, options.org, ({ client, signal }) =>
        updateExportDestinationOperation.execute(
          { ...one(options), ...changes },
          { client, signal },
        ),
      );
    });

  withOne(
    "delete",
    "Delete an export destination and its stored credentials. Exports already written stay in the bucket.",
  ).action((options: OneOptions, command: Command) =>
    run(command, options.org, ({ client, signal }) =>
      deleteExportDestinationOperation.execute(one(options), {
        client,
        signal,
      }),
    ),
  );

  withOne(
    "test",
    "Write a small marker object to the bucket and print what it said. Exits 1 when the write did not land.",
  ).action((options: OneOptions, command: Command) =>
    run(
      command,
      options.org,
      ({ client, signal }) =>
        testExportDestinationOperation.execute(one(options), {
          client,
          signal,
        }),
      (result) => {
        if (!result.ok) setProcessExitCode(1);
      },
    ),
  );
}
