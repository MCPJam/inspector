// A security concern raised in PR review has to reach someone who owns it,
// not sit in a thread nobody reads. A comment or review that names a security
// problem, or the `security` label on a PR, opens one draft repository security
// advisory per PR, naming the triage owner and the remediation SLA. Later flags
// on the same PR are added to that advisory. Drafts are visible only to repo
// admins and security managers, so nothing public points at the flag, as
// SECURITY.md asks. Bot reviewers are skipped by the workflow.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const FLAG_LABEL = "security";
const FLAG =
  /(^|\s)\/security\b|\b(vulnerab\w*|exploit\w*|CVE-\d{4}-\d{4,}|RCE|remote code execution|arbitrary code|XSS|SSRF|CSRF|(sql|command|prompt|code) injection|path traversal|prototype pollution|auth\w* bypass|privilege escalation|security (issue|concern|risk|hole|bug|flaw|problem))\b/i;

/** Whether review text raises a security concern. Quoted lines are someone else's words. */
export function isSecurityFlag(text) {
  return FLAG.test((text ?? "").replace(/^\s*>.*$/gm, ""));
}

/** The PR, where the flag was raised and by whom, or null when the event is no flag. */
export function flagFromEvent(name, event) {
  if (name === "pull_request_target") {
    if (event.label?.name !== FLAG_LABEL) return null;
    return { pr: event.pull_request, url: event.pull_request.html_url, by: event.sender.login };
  }
  const note = name === "pull_request_review" ? event.review : event.comment;
  const pr = event.pull_request ?? (event.issue?.pull_request ? event.issue : null);
  if (!pr || !note || note.user.type === "Bot" || !isSecurityFlag(note.body)) return null;
  return { pr, url: note.html_url, by: note.user.login };
}

export function advisoryDescription({ pr, url, by }, owner) {
  return [
    `@${by} raised a possible security problem on #${pr.number}: ${url}`,
    "",
    `**Owner:** ${owner ? `@${owner}` : "unassigned. Set the SECURITY_TRIAGE_OWNER repository variable."}`,
    "",
    "1. Confirm whether it is a real issue.",
    "2. If it is, set the severity and the affected package here. Remediation SLA from that point: Critical 7 days, High 30 days.",
    "3. Close this advisory with a one-line reason when it is ruled out, or publish it once the fix ships.",
  ].join("\n");
}

/**
 * Open the PR's draft advisory or add the flag to it. Posts nothing on the PR.
 * `gh.list` returns every page of a GitHub list endpoint.
 */
export async function recordFlag(flag, gh, owner, repo) {
  const summary = `Security flag on PR #${flag.pr.number}`;
  const drafts = async () =>
    (await gh.list("/security-advisories?state=draft"))
      .filter((a) => a.summary === summary)
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.ghsa_id.localeCompare(b.ghsa_id));
  let [advisory] = await drafts();
  if (!advisory) {
    const mine = await gh.post("/security-advisories", {
      summary,
      description: advisoryDescription(flag, owner),
      // The API requires one affected package. Triage replaces this placeholder.
      vulnerabilities: [{ package: { ecosystem: "other", name: repo } }],
    });
    // Two flags at the same moment can both find no draft and both create one.
    // The later draft closes itself and its flag moves to the earlier one.
    const [first] = await drafts();
    if (!first || first.ghsa_id === mine.ghsa_id) return;
    await gh.patch(`/security-advisories/${mine.ghsa_id}`, { state: "closed" });
    advisory = first;
  }
  // Appending rewrites the whole description, so a concurrent append can drop
  // this one. Read it back and retry until the line is there.
  for (let attempt = 0; ; attempt++) {
    const { description } = await gh.get(`/security-advisories/${advisory.ghsa_id}`);
    // Match whole lines: a URL ending in #discussion_r100 is a prefix of r1000.
    if (description.split("\n").some((line) => line.endsWith(`: ${flag.url}`))) return;
    if (attempt === 3) throw new Error(`Could not add the flag to ${advisory.ghsa_id}.`);
    await gh.patch(`/security-advisories/${advisory.ghsa_id}`, { description: `${description}\n\nAnother flag from @${flag.by}: ${flag.url}` });
  }
}

export async function main(env = process.env, fetchImpl = fetch) {
  const flag = flagFromEvent(env.GITHUB_EVENT_NAME, JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")));
  if (!flag) return;
  // The default GITHUB_TOKEN cannot write repository advisories. Failing here
  // is deliberate: falling back to a public issue would expose the flag.
  const token = env.SECURITY_ADVISORY_TOKEN;
  if (!token) {
    throw new Error(
      "SECURITY_ADVISORY_TOKEN is not set. Add a repository secret holding a token with " +
        "Repository security advisories: Read and write, so this flag can open a draft advisory.",
    );
  }
  const base = `https://api.github.com/repos/${env.GITHUB_REPOSITORY}`;
  const request = async (url, init = {}) => {
    const res = await fetchImpl(url, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    });
    if (!res.ok) throw new Error(`${init.method ?? "GET"} ${url} -> ${res.status} ${await res.text()}`);
    return res;
  };
  const get = async (path) => (await request(`${base}${path}`)).json();
  const send = (method) => async (path, body) =>
    (await request(`${base}${path}`, { method, body: JSON.stringify(body) })).json();
  // Advisory lists page by cursor, so follow the Link header.
  const list = async (path) => {
    const items = [];
    let url = `${base}${path}${path.includes("?") ? "&" : "?"}per_page=100`;
    while (url) {
      const res = await request(url);
      items.push(...(await res.json()));
      url = res.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
    }
    return items;
  };
  const owner = env.SECURITY_TRIAGE_OWNER;
  if (!owner) console.error("::warning::SECURITY_TRIAGE_OWNER is not set; the advisory names no owner.");
  await recordFlag(flag, { get, list, post: send("POST"), patch: send("PATCH") }, owner, env.GITHUB_REPOSITORY);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
