#!/usr/bin/env bash
# Delete Railway PR preview environments whose PR is no longer open, or that
# are older than MAX_AGE_DAYS whatever their PR's state.
#
# Why this exists: the `destroy-preview` and `destroy-backend-pr-preview`
# jobs only run when GitHub delivers a close event or backend dispatch.
# Historically conflicted PRs missed the pull_request close workflow;
# preview-close.yml now uses pull_request_target to cover those as well.
# A close run can still fail, be cancelled
# by a late backend callback sharing its concurrency group, or be followed by
# an upsert that recreates the environment. Every one of those leaves a full
# inspector running with nothing to stop it. This reaper keys on PR state
# instead of on events, so it catches all of them.
#
# Usage:
#   .github/scripts/reap-preview-envs.sh
#
# Env:
#   RAILWAY_API_TOKEN       (required) Workspace or account token.
#   RAILWAY_PROJECT_ID      (required) Project the preview envs live under.
#   GITHUB_TOKEN            (required) Reads PRs in INSPECTOR_REPO.
#   INSPECTOR_REPO          (required) owner/name for `pr-<n>` envs.
#   BACKEND_REPO            (optional) owner/name for `pr-be-<n>` envs.
#   BACKEND_GITHUB_TOKEN    (optional) Reads PRs in BACKEND_REPO. Without it,
#                           or if it can't list PRs, `pr-be-*` envs are left
#                           alone.
#   STAGING_WORKOS_API_KEY  Needed to deregister the preview URL. Without it
#                           previews with domains are preserved.
#   DRY_RUN                 1 (default) lists what would be reaped; 0 deletes.
#   MAX_DELETIONS           Cap per run (default 50). The rest wait an hour.
#   GRACE_MINUTES           Skip PRs closed more recently than this (default
#                           30) so the close-time destroy job goes first and a
#                           quick reopen isn't raced.
#
#   MAX_AGE_DAYS            Reap previews created more than this many days
#                           ago even while their PR is open (default 0: off).
#                           Without it a preview of a long-open PR stays a
#                           public deployment of whatever it last built.
#
#   TARGET_ENVIRONMENT      Optional exact preview name for close-time cleanup.
#
# Safety:
#   - Only env names matching ^pr-[0-9]+$ or ^pr-be-[0-9]+$ are considered;
#     production, staging and personal envs never match.
#   - An env is deleted only after a direct GET of its PR says `closed`, or
#     when it is past MAX_AGE_DAYS. Any PR lookup failure skips the env.
#   - An env with a custom domain is never deleted; previews don't have one.
#   - The preview URL is deregistered from WorkOS staging first, in strict
#     mode. If that can't be confirmed the env is kept and retried next run —
#     deleting it would release the *.up.railway.app name while its redirect
#     URI is still registered.
#   - Anything that stops an orphan from being reaped for a reason other than
#     policy (PR lookup, WorkOS, Railway delete, unreadable backend PRs) fails
#     the run after every env has been tried, so a broken dependency shows up
#     as a red run instead of an hourly no-op.

set -euo pipefail

: "${RAILWAY_API_TOKEN:?RAILWAY_API_TOKEN must be set}"
: "${RAILWAY_PROJECT_ID:?RAILWAY_PROJECT_ID must be set}"
: "${GITHUB_TOKEN:?GITHUB_TOKEN must be set}"
: "${INSPECTOR_REPO:?INSPECTOR_REPO must be set}"

BACKEND_REPO="${BACKEND_REPO:-}"
BACKEND_GITHUB_TOKEN="${BACKEND_GITHUB_TOKEN:-}"
DRY_RUN="${DRY_RUN:-1}"
MAX_DELETIONS="${MAX_DELETIONS:-50}"
GRACE_MINUTES="${GRACE_MINUTES:-30}"
MAX_AGE_DAYS="${MAX_AGE_DAYS:-0}"
if ! [[ "$MAX_AGE_DAYS" =~ ^[0-9]+$ ]]; then
  echo "::error::MAX_AGE_DAYS must be a whole number of days" >&2
  exit 2
fi
# Bash arithmetic reads a leading zero as octal: 010 would mean 8, 08 aborts.
MAX_AGE_DAYS=$((10#$MAX_AGE_DAYS))
TARGET_ENVIRONMENT="${TARGET_ENVIRONMENT:-}"
if [ -n "$TARGET_ENVIRONMENT" ] && ! [[ "$TARGET_ENVIRONMENT" =~ ^pr-(be-)?[0-9]+$ ]]; then
  echo "::error::TARGET_ENVIRONMENT must be pr-<number> or pr-be-<number>" >&2
  exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RAILWAY_ENDPOINT="https://backboard.railway.app/graphql/v2"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# github_get <token> <path> <outfile>  → prints the HTTP status code.
github_get() {
  local code
  code=$(curl -sS -o "$3" -w "%{http_code}" --max-time 30 \
    -H "Authorization: Bearer $1" \
    -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    "https://api.github.com/$2" || true)
  echo "${code:-000}"
}

# list_open_prs <repo> <token>  → open PR numbers, one per line. Fails on any
# non-200 page so a partial list can never be mistaken for the full one.
list_open_prs() {
  local repo="$1" token="$2" page=1 out code count
  out="$TMP_DIR/open.json"
  while :; do
    code=$(github_get "$token" "repos/${repo}/pulls?state=open&per_page=100&page=${page}" "$out")
    if [ "$code" != "200" ]; then
      echo "::warning::Listing open PRs in ${repo} failed (HTTP ${code}) on page ${page}" >&2
      return 1
    fi
    jq -r '.[].number' "$out" || return 1
    count=$(jq 'length' "$out") || return 1
    [ "$count" -lt 100 ] && return 0
    page=$((page + 1))
  done
}

# pr_verdict <repo> <token> <number>  → closed | open | recent | error:<code>
pr_verdict() {
  local out="$TMP_DIR/pr.json" code
  code=$(github_get "$2" "repos/$1/pulls/$3" "$out")
  if [ "$code" != "200" ]; then
    echo "error:${code}"
    return 0
  fi
  jq -r --argjson now "$(date +%s)" --argjson grace "$((GRACE_MINUTES * 60))" '
    if .state != "closed" then "open"
    elif (.closed_at | fromdateiso8601) > ($now - $grace) then "recent"
    else "closed" end' "$out"
}

PAYLOAD=$(jq -nc \
  --arg q 'query P($id: String!){ project(id: $id){ environments { edges { node { id name createdAt serviceInstances { edges { node { domains { serviceDomains { domain } customDomains { domain } } } } } } } } } }' \
  --arg id "$RAILWAY_PROJECT_ID" \
  '{query: $q, variables: {id: $id}}')
ENVS_FILE="$TMP_DIR/envs.json"
curl -fsS --max-time 60 -X POST "$RAILWAY_ENDPOINT" \
  -H "Authorization: Bearer $RAILWAY_API_TOKEN" \
  -H "Content-Type: application/json" \
  --data "$PAYLOAD" >"$ENVS_FILE"
if jq -e '.errors' "$ENVS_FILE" >/dev/null 2>&1; then
  echo "::error::Listing Railway environments failed:" >&2
  jq '.errors' "$ENVS_FILE" >&2
  exit 1
fi

# One line per preview env:
#   <id> <name> <first service domain or -> <service domain count> <custom domain count> <created epoch>
# An env with no creation time counts as created now, so it never expires.
PREVIEWS_FILE="$TMP_DIR/previews.tsv"
jq -r --arg target "$TARGET_ENVIRONMENT" '
  .data.project.environments.edges[].node
  | select(.name | test("^pr-(be-)?[0-9]+$"))
  | select($target == "" or .name == $target)
  | [ .id,
      .name,
      ([.serviceInstances.edges[].node.domains.serviceDomains[].domain] | first // "-"),
      ([.serviceInstances.edges[].node.domains.serviceDomains[]] | length),
      ([.serviceInstances.edges[].node.domains.customDomains[]] | length),
      ((if .createdAt then .createdAt | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601 else now end) | floor)
    ] | @tsv' "$ENVS_FILE" >"$PREVIEWS_FILE"

if [ ! -s "$PREVIEWS_FILE" ]; then
  echo "No matching preview environments; nothing to delete."
  exit 0
fi

# Scheduled sweeps report the full WorkOS list count to diagnose pagination.
# Targeted closes rely on the strict per-preview check below, which also reads
# every page. Avoid a global dependency for previews that never had a URL.
WORKOS_REDIRECTS="not checked (no STAGING_WORKOS_API_KEY)"
if [ -n "$TARGET_ENVIRONMENT" ]; then
  WORKOS_REDIRECTS="checked per preview when it has a domain"
elif [ -n "${STAGING_WORKOS_API_KEY:-}" ]; then
  if ! WORKOS_REDIRECTS=$("$SCRIPT_DIR/workos-cleanup.sh" --count redirect_uris); then
    echo "::error::Couldn't read the full WorkOS redirect URI list; reaping nothing" >&2
    exit 1
  fi
fi

OPEN_INSPECTOR=""
if [ -z "$TARGET_ENVIRONMENT" ]; then
  if ! OPEN_INSPECTOR=$(list_open_prs "$INSPECTOR_REPO" "$GITHUB_TOKEN"); then
    echo "::error::Could not list open PRs in ${INSPECTOR_REPO}; reaping nothing" >&2
    exit 1
  fi
fi
BACKEND_OK=0
OPEN_BACKEND=""
if [ -n "$BACKEND_REPO" ] && [ -n "$BACKEND_GITHUB_TOKEN" ]; then
  if [ -n "$TARGET_ENVIRONMENT" ]; then
    # A targeted close does its authoritative GET below. It must not depend
    # on a repository-wide PR listing (especially one in the other repo).
    BACKEND_OK=1
  elif OPEN_BACKEND=$(list_open_prs "$BACKEND_REPO" "$BACKEND_GITHUB_TOKEN"); then
    BACKEND_OK=1
  fi
fi
if [ "$BACKEND_OK" -eq 0 ] && { [ -z "$TARGET_ENVIRONMENT" ] || [[ "$TARGET_ENVIRONMENT" == pr-be-* ]]; }; then
  echo "::warning::Backend PRs can't be read; leaving every pr-be-* environment alone" >&2
fi

is_open() { grep -qx "$2" <<<"$1"; }

TOTAL=0 KEPT_OPEN=0 REAPED=0 EXPIRED_COUNT=0 DEFERRED=0 FAILED=0 SKIPPED=0
EXPIRES_BEFORE=0
if [ "$MAX_AGE_DAYS" -gt 0 ]; then
  EXPIRES_BEFORE=$(( $(date +%s) - MAX_AGE_DAYS * 86400 ))
fi
SKIPPED_LINES=""
REAPED_LINES=""

# skip: kept on purpose. fail: kept because something broke; fails the run.
skip() {
  SKIPPED=$((SKIPPED + 1))
  SKIPPED_LINES+="| \`$1\` | $2 |"$'\n'
}
fail() {
  FAILED=$((FAILED + 1))
  SKIPPED_LINES+="| \`$1\` | **$2** |"$'\n'
}

# Read from fd 3 so nothing inside the loop can consume the list via stdin.
while IFS=$'\t' read -r ENV_ID ENV_NAME DOMAIN SERVICE_DOMAINS CUSTOM_DOMAINS CREATED_AT <&3; do
  TOTAL=$((TOTAL + 1))
  EXPIRED=0
  if [ "$CREATED_AT" -lt "$EXPIRES_BEFORE" ]; then EXPIRED=1; fi
  if [[ "$ENV_NAME" =~ ^pr-be-([0-9]+)$ ]]; then
    NUMBER="${BASH_REMATCH[1]}" REPO="$BACKEND_REPO" TOKEN="$BACKEND_GITHUB_TOKEN" OPEN="$OPEN_BACKEND"
    if [ "$BACKEND_OK" -eq 0 ]; then
      fail "$ENV_NAME" "backend PRs unreadable"
      continue
    fi
  else
    NUMBER="${ENV_NAME#pr-}" REPO="$INSPECTOR_REPO" TOKEN="$GITHUB_TOKEN" OPEN="$OPEN_INSPECTOR"
  fi

  if [ "$EXPIRED" -eq 0 ] && is_open "$OPEN" "$NUMBER"; then
    KEPT_OPEN=$((KEPT_OPEN + 1))
    continue
  fi
  if [ "$CUSTOM_DOMAINS" != "0" ]; then
    skip "$ENV_NAME" "has a custom domain"
    continue
  fi
  # WorkOS holds one preview URL per env; with several there's no telling
  # which one was registered.
  if [ "$SERVICE_DOMAINS" -gt 1 ]; then
    skip "$ENV_NAME" "has ${SERVICE_DOMAINS} service domains"
    continue
  fi
  # "-" means no service domain: the env never got a preview URL.
  if [ "$DOMAIN" != "-" ] && ! [[ "$DOMAIN" =~ ^[A-Za-z0-9-]+\.up\.railway\.app$ ]]; then
    skip "$ENV_NAME" "unexpected domain ${DOMAIN}"
    continue
  fi
  if [ "$REAPED" -ge "$MAX_DELETIONS" ]; then
    DEFERRED=$((DEFERRED + 1))
    continue
  fi

  WHY="${REPO}#${NUMBER}"
  if [ "$EXPIRED" -eq 1 ]; then
    WHY+=" (older than ${MAX_AGE_DAYS}d)"
  else
    VERDICT=$(pr_verdict "$REPO" "$TOKEN" "$NUMBER")
    case "$VERDICT" in
      closed) ;;
      open) KEPT_OPEN=$((KEPT_OPEN + 1)); continue ;;
      recent) skip "$ENV_NAME" "closed under ${GRACE_MINUTES}m ago"; continue ;;
      *) fail "$ENV_NAME" "PR lookup failed (${VERDICT#error:})"; continue ;;
    esac
  fi

  if [ "$DRY_RUN" != "0" ]; then
    echo "would reap ${ENV_NAME} (${WHY}, ${DOMAIN})"
    REAPED=$((REAPED + 1))
    EXPIRED_COUNT=$((EXPIRED_COUNT + EXPIRED))
    REAPED_LINES+="| \`$ENV_NAME\` | ${WHY} |"$'\n'
    continue
  fi

  # An env with no service domain never got a preview URL, so there is
  # nothing registered with WorkOS to remove.
  if [ "$DOMAIN" != "-" ]; then
    if ! WORKOS_CLEANUP_STRICT=1 \
      "$SCRIPT_DIR/workos-cleanup.sh" "https://${DOMAIN}"; then
      fail "$ENV_NAME" "WorkOS redirect URI removal unconfirmed; retrying next run"
      continue
    fi
  fi

  if "$SCRIPT_DIR/railway-retry.sh" "$SCRIPT_DIR/railway-env.sh" delete "$ENV_ID"; then
    REAPED=$((REAPED + 1))
    EXPIRED_COUNT=$((EXPIRED_COUNT + EXPIRED))
    REAPED_LINES+="| \`$ENV_NAME\` | ${WHY} |"$'\n'
  else
    fail "$ENV_NAME" "Railway delete failed"
  fi
done 3<"$PREVIEWS_FILE"

VERB="Reaped" verb="reaped"
if [ "$DRY_RUN" != "0" ]; then VERB="Would reap" verb="would reap"; fi
SUMMARY="### Preview reaper"$'\n\n'
SUMMARY+="${TOTAL} preview environments: ${KEPT_OPEN} kept (PR open), ${verb} ${REAPED} (${EXPIRED_COUNT} past max age), deferred ${DEFERRED} (cap ${MAX_DELETIONS}/run), skipped ${SKIPPED}, failed ${FAILED}."$'\n'
SUMMARY+="WorkOS redirect URIs read: ${WORKOS_REDIRECTS}."$'\n'
if [ -n "$REAPED_LINES" ]; then
  SUMMARY+=$'\n'"| ${VERB} | PR |"$'\n'"|---|---|"$'\n'"${REAPED_LINES}"
fi
if [ -n "$SKIPPED_LINES" ]; then
  SUMMARY+=$'\n'"| Kept | Why (bold = failure) |"$'\n'"|---|---|"$'\n'"${SKIPPED_LINES}"
fi
echo "$SUMMARY"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  echo "$SUMMARY" >>"$GITHUB_STEP_SUMMARY"
fi

[ "$FAILED" -eq 0 ]
