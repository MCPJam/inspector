#!/usr/bin/env python3
"""Push scored leads to Attio workspace.

For each row in scored_leads_all.csv:
  1. Upsert a `people` record matched on email_addresses.
  2. Add the record to the `MCPJam April 2026 Outreach` list with
     icp_score / segment / sequence / sequence_status attributes set.
     (last_touch_at intentionally left null — no touches yet.)

Requires ATTIO_API_KEY in env (scopes: record_permission:read-write,
list_entry:read-write, object_configuration:read).

Concurrency: ThreadPoolExecutor with 8 workers. Retries 429/5xx.

Usage:
  python3 scripts/push_attio.py                     # all 1273 rows
  python3 scripts/push_attio.py --limit 100         # only top 100
  python3 scripts/push_attio.py --min-score 50      # only score >= 50
  python3 scripts/push_attio.py --dry-run           # print plan, no writes
"""
import argparse
import csv
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from threading import Lock

ROOT = Path(__file__).resolve().parent.parent
SCORED_CSV = ROOT / "scored_leads_all.csv"

API_BASE = "https://api.attio.com/v2"
LIST_SLUG = "mcpjam_april_2026_outreach"
PEOPLE_OBJECT = "people"
POSTHOG_PROJECT_ID = 212744

# Mapping: score segment → which sequence bucket the lead goes into
ACTIVE_SEGMENTS = {"power_user", "active_explorer"}


def api_request(method, path, api_key, body=None, params=None, retries=5):
    url = f"{API_BASE}{path}"
    if params:
        url += "?" + urllib.parse.urlencode(params)
    data = json.dumps(body).encode() if body is not None else None
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    last_err = None
    for attempt in range(retries):
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.loads(resp.read().decode() or "{}")
        except urllib.error.HTTPError as e:
            body_text = e.read().decode(errors="replace")
            if e.code in (429, 500, 502, 503, 504):
                sleep_s = (2 ** attempt) * 0.5
                time.sleep(sleep_s)
                last_err = f"HTTP {e.code}: {body_text[:200]}"
                continue
            raise RuntimeError(f"{method} {path} failed: HTTP {e.code}: {body_text[:500]}")
        except urllib.error.URLError as e:
            sleep_s = (2 ** attempt) * 0.5
            time.sleep(sleep_s)
            last_err = str(e)
    raise RuntimeError(f"{method} {path} exhausted retries: {last_err}")


def to_date(s: str):
    """Normalize various timestamp formats to YYYY-MM-DD. Returns None if unparseable."""
    if not s:
        return None
    s = s.strip()
    if not s:
        return None
    for fmt in ("%Y-%m-%dT%H:%M:%S.%f%z", "%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(s.replace("Z", "+0000"), fmt)
            return dt.strftime("%Y-%m-%d")
        except ValueError:
            continue
    return None


def to_int(s, default=0):
    try:
        return int(float(s))
    except (TypeError, ValueError):
        return default


def gt_zero(s) -> bool:
    return to_int(s, 0) > 0


def split_name(full_name: str):
    full_name = (full_name or "").strip()
    if not full_name:
        return None
    parts = full_name.split()
    if len(parts) == 1:
        return {"first_name": parts[0], "last_name": "", "full_name": full_name}
    return {"first_name": parts[0], "last_name": " ".join(parts[1:]), "full_name": full_name}


def upsert_person(row, api_key):
    email = (row.get("email") or "").strip().lower()
    if not email:
        return None

    values = {
        "email_addresses": [email],
    }
    name_obj = split_name(row.get("name") or row.get("Name") or "")
    if name_obj:
        values["name"] = [name_obj]
    title = (row.get("Title") or row.get("Headline") or "").strip()
    if title:
        values["job_title"] = title
    linkedin = (row.get("LinkedIn URL") or row.get("LinkedIn") or "").strip()
    if linkedin:
        values["linkedin"] = linkedin
    desc = (row.get("Headline") or "").strip()
    if desc:
        values["description"] = desc

    # mcpjam_* custom attributes — derived from Clay + PostHog rollup
    signup_date = to_date(row.get("signed_up"))
    if signup_date:
        values["mcpjam_signup_date"] = signup_date
    # last_active: prefer the later of Clay last_active and PostHog last_seen
    dates = [to_date(row.get("last_active")), to_date(row.get("ph_last_seen"))]
    dates = [d for d in dates if d]
    if dates:
        values["mcpjam_last_active"] = max(dates)
    if row.get("power_score"):
        values["mcpjam_power_score"] = to_int(row.get("power_score"))
    if row.get("ph_total_events"):
        values["mcpjam_total_events"] = to_int(row.get("ph_total_events"))
    plan = (row.get("plan") or "").strip()
    if plan:
        values["mcpjam_plan"] = plan
    values["mcpjam_used_app_builder"] = gt_zero(row.get("ph_ev_app_builder"))
    values["mcpjam_used_evals"] = gt_zero(row.get("ph_ev_eval_suite"))
    values["mcpjam_used_servers_tab"] = gt_zero(row.get("ph_ev_servers_tab"))
    top_event = (row.get("ph_top_event") or "").strip()
    if top_event:
        values["mcpjam_top_event"] = top_event
    # Only link to PostHog if we have a real person_id
    person_id = (row.get("ph_person_id") or "").strip()
    if person_id:
        values["posthog_profile_url"] = (
            f"https://us.posthog.com/project/{POSTHOG_PROJECT_ID}/persons/{person_id}"
        )

    body = {"data": {"values": values}}
    resp = api_request(
        "PUT",
        f"/objects/{PEOPLE_OBJECT}/records",
        api_key,
        body=body,
        params={"matching_attribute": "email_addresses"},
    )
    return resp["data"]["id"]["record_id"]


def add_to_list(record_id, row, api_key):
    segment = row.get("segment") or "dormant"
    score_str = row.get("icp_score") or "0"
    try:
        score = int(float(score_str))
    except (TypeError, ValueError):
        score = 0
    sequence = "active_sequence" if segment in ACTIVE_SEGMENTS else "dormant_sequence"

    entry_values = {
        "icp_score": score,
        "segment": segment,
        "sequence": sequence,
        "sequence_status": "not_started",
    }
    body = {
        "data": {
            "parent_record_id": record_id,
            "parent_object": PEOPLE_OBJECT,
            "entry_values": entry_values,
        }
    }
    try:
        resp = api_request("POST", f"/lists/{LIST_SLUG}/entries", api_key, body=body)
        return resp["data"]["id"]["entry_id"]
    except RuntimeError as e:
        # Duplicate (record already in list) — Attio returns 400 with a specific code.
        if "duplicate" in str(e).lower() or "already" in str(e).lower():
            return "DUPLICATE"
        raise


def process_row(row, api_key):
    email = row.get("email", "")
    try:
        record_id = upsert_person(row, api_key)
        if not record_id:
            return (email, "SKIP_NO_EMAIL", None)
        entry = add_to_list(record_id, row, api_key)
        return (email, "OK", entry)
    except Exception as e:
        return (email, "ERROR", str(e)[:300])


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--limit", type=int, default=None, help="Cap number of rows pushed")
    p.add_argument("--min-score", type=int, default=None, help="Only push rows with icp_score >= N")
    p.add_argument("--workers", type=int, default=8, help="Concurrent workers (default 8)")
    p.add_argument("--dry-run", action="store_true", help="Print plan and exit")
    args = p.parse_args()

    api_key = os.environ.get("ATTIO_API_KEY")
    if not api_key and not args.dry_run:
        print("ERROR: ATTIO_API_KEY not set", file=sys.stderr)
        sys.exit(1)

    with open(SCORED_CSV) as f:
        rows = list(csv.DictReader(f))

    if args.min_score is not None:
        rows = [r for r in rows if int(float(r.get("icp_score") or 0)) >= args.min_score]
    if args.limit:
        rows = rows[: args.limit]

    print(f"rows to push: {len(rows)}")
    if args.dry_run:
        print("dry-run — first 5 planned payloads:")
        for r in rows[:5]:
            print(f"  {r.get('icp_score'):>3}  {r.get('email'):<40}  seg={r.get('segment')}")
        return

    start = time.time()
    lock = Lock()
    done = 0
    stats = {"OK": 0, "ERROR": 0, "SKIP_NO_EMAIL": 0, "DUPLICATE": 0}
    errors = []

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futures = {ex.submit(process_row, r, api_key): r for r in rows}
        for fut in as_completed(futures):
            email, status, detail = fut.result()
            with lock:
                done += 1
                if status == "OK" and detail == "DUPLICATE":
                    stats["DUPLICATE"] += 1
                else:
                    stats[status] = stats.get(status, 0) + 1
                if status == "ERROR":
                    errors.append((email, detail))
                if done % 25 == 0 or done == len(rows):
                    elapsed = time.time() - start
                    rate = done / elapsed if elapsed else 0
                    print(f"  {done}/{len(rows)}  {elapsed:.0f}s  {rate:.1f}/s  {stats}")

    print(f"\nfinal: {stats}")
    if errors:
        print(f"\nfirst 10 errors:")
        for email, detail in errors[:10]:
            print(f"  {email}: {detail}")


if __name__ == "__main__":
    main()
