import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * Pull-request checks that keep the Python SDK's version honest (plan v0.4,
 * step 19). They stay off while `@mcpjam/python` is in changesets' `ignore`
 * list, which it is until GA.
 *
 * - Protocol semver: `sdk/src/driver/protocol.schema.json` against the base
 *   commit. A breaking change needs an `@mcpjam/python` major changeset, an
 *   addition at least a minor.
 * - Hand-written API: a change under `python/src/` outside the generated
 *   code needs an `@mcpjam/python` changeset.
 */

export const PYTHON = "@mcpjam/python";
const LEVELS = { none: 0, patch: 1, minor: 2, major: 3 };

export function pythonReleasesActive(changesetConfig) {
  return !(changesetConfig.ignore ?? []).includes(PYTHON);
}

/** The highest `@mcpjam/python` bump among changeset files' front matter. */
export function changesetBump(files) {
  let bump = "none";
  for (const text of files) {
    const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
    for (const line of front.split("\n")) {
      const match = /^\s*["']?@mcpjam\/python["']?\s*:\s*(major|minor|patch)\s*$/.exec(line);
      if (match && LEVELS[match[1]] > LEVELS[bump]) bump = match[1];
    }
  }
  return bump;
}

const types = (schema) =>
  schema.type === undefined ? null : new Set([schema.type].flat());
/** The values a schema allows, when it lists them: `enum`, or `const` as a one-value enum. */
const values = (schema) =>
  Array.isArray(schema.enum) ? schema.enum : "const" in schema ? [schema.const] : null;
const isSchema = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isObjectSchema = (schema) =>
  types(schema)?.has("object") || "properties" in schema || "additionalProperties" in schema;
/** Whether an object schema takes keys beyond its properties: true, absent or a schema. */
const takesExtraKeys = (schema) => schema.additionalProperties !== false;

/**
 * How the protocol changed between two schema files: `major` when a client
 * written against the base could break, `minor` for additions, `none`
 * otherwise, with the reasons.
 */
export function protocolChange(base, head) {
  const reasons = [];
  const note = (level, text) => reasons.push({ level, text });
  for (const name of Object.keys(base.methods)) {
    if (!(name in head.methods)) note("major", `method ${name} was removed`);
  }
  for (const [name, method] of Object.entries(head.methods)) {
    const before = base.methods[name];
    if (!before) {
      note("minor", `method ${name} was added`);
      continue;
    }
    compare(before.params, head.methods[name].params, `${name} params`, note, before.params, method.params);
    if (before.result && method.result) {
      compare(before.result, method.result, `${name} result`, note, before.result, method.result, true);
    }
  }
  // The driver writes the callback envelope and the client reads it, so a
  // change in either direction counts: it is compared as params and as a result.
  const [baseCallbacks, headCallbacks] = [base.callbacks ?? {}, head.callbacks ?? {}];
  for (const name of Object.keys(baseCallbacks)) {
    if (!(name in headCallbacks)) note("major", `callback ${name} was removed`);
  }
  for (const [name, schema] of Object.entries(headCallbacks)) {
    const before = baseCallbacks[name];
    if (!before) {
      note("minor", `callback ${name} was added`);
      continue;
    }
    compare(before, schema, `${name} envelope`, note, before, schema);
    compare(before, schema, `${name} envelope`, note, before, schema, true);
  }
  if (JSON.stringify(base.constants ?? {}) !== JSON.stringify(head.constants ?? {})) {
    note("minor", "the protocol's constants changed");
  }
  const level = reasons.reduce((top, { level }) => (LEVELS[level] > LEVELS[top] ? level : top), "none");
  return { level, reasons };
}

function resolve(schema, root) {
  const ref = schema?.$ref;
  if (typeof ref !== "string" || !ref.startsWith("#/$defs/")) return schema;
  return root.$defs?.[ref.slice("#/$defs/".length)] ?? schema;
}

/**
 * Compares a base and a head schema at `path`. For params a narrower head
 * breaks callers; for results (`output`) a wider head breaks readers.
 */
function compare(baseIn, headIn, path, note, baseRoot, headRoot, output = false, seen = new Set()) {
  const base = resolve(baseIn, baseRoot);
  const head = resolve(headIn, headRoot);
  if (!base || !head || typeof base !== "object" || typeof head !== "object") return;
  // A recursive $def (a JSON value, say) would otherwise descend forever.
  if (seen.has(path) || path.split(/[.[]/).length > 40) return;
  seen.add(path);

  // Narrowing breaks a caller's params; widening breaks a reader's result.
  const narrowed = output ? "minor" : "major";
  const widened = output ? "major" : "minor";
  const [before, after] = [types(base), types(head)];
  if (before && after) {
    // integer -> number accepts every value it did, so it widens params
    // harmlessly; in a result it turns the generated field from int to float.
    const removed = [...before].filter((t) => !after.has(t) && (output || !(t === "integer" && after.has("number"))));
    const added = [...after].filter((t) => !before.has(t) && (output || !(t === "number" && before.has("integer"))));
    if (removed.length) note(narrowed, `${path}: type no longer allows ${removed.join(", ")}`);
    if (added.length) note(widened, `${path}: type now also allows ${added.join(", ")}`);
  } else if (!before && after) {
    note(narrowed, `${path}: type is now limited to ${[...after].join(", ")}`);
  } else if (before && !after) {
    note(widened, `${path}: type is no longer limited to ${[...before].join(", ")}`);
  }
  const [baseValues, headValues] = [values(base), values(head)];
  if (baseValues && headValues) {
    const gone = baseValues.filter((v) => !headValues.includes(v));
    const fresh = headValues.filter((v) => !baseValues.includes(v));
    if (gone.length) note(narrowed, `${path}: values lost ${gone.map(String).join(", ")}`);
    if (fresh.length) note(widened, `${path}: values gained ${fresh.map(String).join(", ")}`);
  } else if (!baseValues && headValues) {
    note(narrowed, `${path}: values are now limited to ${headValues.map(String).join(", ")}`);
  } else if (baseValues && !headValues) {
    note(widened, `${path}: values are no longer limited to ${baseValues.map(String).join(", ")}`);
  }

  const baseProps = base.properties ?? {};
  const headProps = head.properties ?? {};
  const baseRequired = new Set(base.required ?? []);
  const headRequired = new Set(head.required ?? []);
  for (const prop of Object.keys(baseProps)) {
    if (!(prop in headProps)) {
      note(output && !baseRequired.has(prop) ? "minor" : "major", `${path}: field ${prop} was removed`);
    } else {
      compare(baseProps[prop], headProps[prop], `${path}.${prop}`, note, baseRoot, headRoot, output, seen);
    }
  }
  for (const prop of Object.keys(headProps)) {
    if (prop in baseProps) continue;
    note(headRequired.has(prop) && !output ? "major" : "minor", `${path}: field ${prop} was added${headRequired.has(prop) ? " as required" : ""}`);
  }
  for (const prop of headRequired) {
    if (prop in baseProps && !baseRequired.has(prop)) note(output ? "minor" : "major", `${path}: field ${prop} became required`);
  }
  for (const prop of baseRequired) {
    if (prop in headProps && !headRequired.has(prop)) note(output ? "major" : "minor", `${path}: field ${prop} became optional`);
  }

  if (base.items && head.items) compare(base.items, head.items, `${path}[]`, note, baseRoot, headRoot, output, seen);
  if (isObjectSchema(base) && isObjectSchema(head) && takesExtraKeys(base) !== takesExtraKeys(head)) {
    if (takesExtraKeys(base)) note(narrowed, `${path}: no longer takes keys beyond its fields`);
    else note(widened, `${path}: now takes keys beyond its fields`);
  }
  // A record's value schema, as for items.
  if (isSchema(base.additionalProperties) && isSchema(head.additionalProperties)) {
    compare(base.additionalProperties, head.additionalProperties, `${path}{}`, note, baseRoot, headRoot, output, seen);
  }
  for (const combinator of ["anyOf", "oneOf"]) {
    const [a, b] = [base[combinator], head[combinator]];
    if (!Array.isArray(a) || !Array.isArray(b)) continue;
    // Each base variant is compared with its closest head variant, so a field
    // added inside a variant reads as an addition, not a removed variant.
    const unmatched = new Set(b.keys());
    a.forEach((variant, index) => {
      const match = closest(resolve(variant, baseRoot), b, headRoot, unmatched);
      if (match === undefined) {
        note(output ? "minor" : "major", `${path}: ${combinator} variant ${index} was removed`);
        return;
      }
      unmatched.delete(match);
      compare(variant, b[match], `${path}<${index}>`, note, baseRoot, headRoot, output, seen);
    });
    for (const index of unmatched) note(output ? "major" : "minor", `${path}: ${combinator} variant ${index} was added`);
  }
}

/** The unmatched head variant sharing the most fields with `variant`. */
function closest(variant, candidates, root, unmatched) {
  const fields = (schema) => new Set(Object.keys(schema?.properties ?? {}));
  const own = fields(variant);
  let best;
  let bestScore = 0;
  for (const index of unmatched) {
    const candidate = resolve(candidates[index], root);
    const shared = [...fields(candidate)].filter((field) => own.has(field)).length;
    const sameType = JSON.stringify(variant?.type) === JSON.stringify(candidate?.type) ? 1 : 0;
    const score = JSON.stringify(variant) === JSON.stringify(candidate) ? Infinity : shared * 2 + sameType;
    if (score > bestScore) [best, bestScore] = [index, score];
  }
  return best;
}

/** Files under `python/src/` that people write, not the generator. */
export function handWrittenPython(changedFiles) {
  return changedFiles.filter(
    (file) => file.startsWith("python/src/") && !file.startsWith("python/src/mcpjam/_generated/") && !file.includes("__pycache__")
  );
}

/** What the PR needs, and whether it has it. */
export function checkPythonRelease({ active, protocol, handWritten, bump }) {
  if (!active) return { ok: true, message: `${PYTHON} is in changesets' ignore list, so these checks are off until GA.` };
  const needed =
    protocol.level === "major" ? "major" : protocol.level === "minor" ? "minor" : handWritten.length ? "patch" : "none";
  if (LEVELS[bump] >= LEVELS[needed]) {
    return { ok: true, message: needed === "none" ? "No Python release needed." : `The ${bump} changeset covers it.` };
  }
  const why = [
    ...protocol.reasons.filter((r) => r.level === needed || needed === "patch").map((r) => `- ${r.text}`),
    ...(needed === "patch" ? handWritten.map((file) => `- ${file} changed`) : []),
  ];
  return {
    ok: false,
    message:
      `This PR needs an ${PYTHON} ${needed} changeset (it has ${bump === "none" ? "none" : `a ${bump}`}):\n${why.join("\n")}\n\n` +
      `Add one with \`npx changeset\`, choosing ${PYTHON} and "${needed}".`,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const base = process.argv[process.argv.indexOf("--base") + 1];
  if (!base || base.startsWith("--")) throw new Error("Usage: python-release-checks.mjs --base <ref>");
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  const changed = git("diff", "--name-only", `${base}...HEAD`).split("\n").filter(Boolean);
  const added = git("diff", "--name-only", "--diff-filter=AM", `${base}...HEAD`, "--", ".changeset/*.md")
    .split("\n")
    .filter(Boolean);
  const schema = "sdk/src/driver/protocol.schema.json";
  // A base that predates the driver has no schema: everything is an addition.
  const baseHasSchema = spawnSync("git", ["cat-file", "-e", `${base}:${schema}`]).status === 0;
  const baseSchema = baseHasSchema ? JSON.parse(git("show", `${base}:${schema}`)) : { methods: {} };
  const result = checkPythonRelease({
    active: pythonReleasesActive(JSON.parse(readFileSync(".changeset/config.json", "utf8"))),
    protocol: protocolChange(baseSchema, JSON.parse(readFileSync(schema, "utf8"))),
    handWritten: handWrittenPython(changed),
    bump: changesetBump(added.map((file) => readFileSync(file, "utf8"))),
  });
  console.log(result.message);
  if (!result.ok) process.exit(1);
}
