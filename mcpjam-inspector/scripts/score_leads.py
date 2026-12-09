#!/usr/bin/env python3
"""Score the Clay union cohort across four dimensions and emit three CSVs:

  scored_leads_all.csv        — all 1273 rows, score cols added, sorted desc
  scored_leads_top100.csv     — top 100 by score
  scored_leads_by_segment.csv — bucketed by segment

Scoring (max 100):
  title seniority      0–30
  posthog power        0–40
  recency              0–15
  multi-signup boost   0–15
"""
import csv
import math
import re
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UNION = ROOT / "clay_union.csv"
ROLLUP = ROOT / "posthog_rollup.csv"
OUT_ALL = ROOT / "scored_leads_all.csv"
OUT_TOP = ROOT / "scored_leads_top100.csv"
OUT_SEG = ROOT / "scored_leads_by_segment.csv"

# reference "today" — use last_seen max from rollup as the observation anchor
NOW = datetime(2026, 4, 10, tzinfo=timezone.utc)


# --- Title seniority ----------------------------------------------------------

TITLE_RULES = [
    (30, re.compile(r"\b(ceo|cto|cfo|coo|cpo|cmo|cro|chief|founder|co-?founder|owner)\b", re.I)),
    (25, re.compile(r"\b(vp|vice\s*president|head\s*of|svp|evp)\b", re.I)),
    (20, re.compile(r"\b(director|principal|staff|architect|distinguished)\b", re.I)),
    (15, re.compile(r"\b(senior|sr\.?|lead|manager|mgr)\b", re.I)),
    (5,  re.compile(r"\b(junior|jr\.?|intern|student|trainee|graduate)\b", re.I)),
    (10, re.compile(r"\b(engineer|developer|analyst|designer|scientist|consultant|specialist|pm|product)\b", re.I)),
]

def title_score(title: str) -> int:
    t = (title or "").strip()
    if not t:
        return 0
    # junior has to be checked before the generic "engineer" match
    for pts, rx in TITLE_RULES:
        if rx.search(t):
            # special case: "junior engineer" → 5 (junior wins by rule order)
            return pts
    return 0


# --- PostHog power ------------------------------------------------------------

def power_score(row) -> int:
    """0–40. Log-scaled on total events + feature bonuses."""
    if not row:
        return 0
    total = int(row.get("total_events", 0) or 0)
    if total <= 0:
        return 0
    # log10(total) — 100=2, 1k=3, 10k=4, 100k=5
    base = min(25, round(math.log10(max(total, 1)) * 6))  # cap base at 25
    bonus = 0
    if int(row.get("ev_app_builder", 0) or 0) > 0:
        bonus += 5
    if int(row.get("ev_execute_tool", 0) or 0) > 0:
        bonus += 3
    if int(row.get("ev_eval_suite", 0) or 0) > 0:
        bonus += 5
    if int(row.get("ev_mcp_apps", 0) or 0) > 0:
        bonus += 2
    return min(40, base + bonus)


# --- Recency ------------------------------------------------------------------

def parse_dt(s: str):
    if not s:
        return None
    s = s.strip()
    # Clay: "2026-04-07 14:25"; PostHog: "2026-04-07T14:25:31.123000Z"
    for fmt in ("%Y-%m-%dT%H:%M:%S.%f%z", "%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(s.replace("Z", "+0000"), fmt)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt
        except ValueError:
            continue
    return None

def recency_score(last_active_clay: str, last_seen_ph: str) -> int:
    candidates = [parse_dt(last_active_clay), parse_dt(last_seen_ph)]
    candidates = [c for c in candidates if c]
    if not candidates:
        return 0
    latest = max(candidates)
    days = (NOW - latest).days
    if days <= 7:
        return 15
    if days <= 30:
        return 10
    if days <= 60:
        return 5
    return 0


# --- Segments -----------------------------------------------------------------

def segment_bucket(clay_row, ph_row) -> str:
    total = int((ph_row or {}).get("total_events", 0) or 0)
    sessions = int((ph_row or {}).get("sessions", 0) or 0)
    last_seen = parse_dt((ph_row or {}).get("last_seen", "")) or parse_dt(clay_row.get("last_active", ""))
    days_since = (NOW - last_seen).days if last_seen else 999

    # power_user: lots of events, deep feature use, recent
    hv_hits = sum(
        1 for k in ("ev_app_builder", "ev_execute_tool", "ev_eval_suite", "ev_mcp_apps")
        if int((ph_row or {}).get(k, 0) or 0) > 0
    )
    if total >= 2000 and hv_hits >= 2 and days_since <= 30:
        return "power_user"
    if total >= 300 and days_since <= 30:
        return "active_explorer"
    if sessions <= 1 and total > 0:
        return "single_session"
    try:
        signed_up = parse_dt(clay_row.get("signed_up", ""))
    except Exception:
        signed_up = None
    if signed_up and (NOW - signed_up).days <= 14 and total < 20:
        return "stalled_onboarding"
    return "dormant"


# --- Multi-signup boost -------------------------------------------------------

def domain_from_email(email: str) -> str:
    return (email or "").split("@", 1)[-1].lower().strip()

def normalize_org(org: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (org or "").lower())


def main():
    # Load rollup keyed by email
    ph_by_email = {}
    with open(ROLLUP) as f:
        for r in csv.DictReader(f):
            ph_by_email[(r["email"] or "").strip().lower()] = r

    # Load Clay union
    with open(UNION) as f:
        clay_rows = list(csv.DictReader(f))

    # Build org histogram for multi-signup boost
    org_counts = Counter()
    domain_counts = Counter()
    for r in clay_rows:
        org_key = normalize_org(r.get("Org", ""))
        if org_key:
            org_counts[org_key] += 1
        dom = domain_from_email(r.get("email", ""))
        if dom and dom not in {"gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com", "proton.me", "protonmail.com", "me.com", "live.com", "googlemail.com"}:
            domain_counts[dom] += 1

    scored = []
    for r in clay_rows:
        email = (r.get("email") or "").strip().lower()
        ph = ph_by_email.get(email, {})

        ts = title_score(r.get("Title") or r.get("Headline") or r.get("Title - Experience") or "")
        ps = power_score(ph)
        rs = recency_score(r.get("last_active", ""), ph.get("last_seen", ""))

        org_key = normalize_org(r.get("Org", ""))
        dom = domain_from_email(email)
        multi = 0
        if org_key and org_counts[org_key] >= 2:
            multi = 15
        elif dom and domain_counts[dom] >= 2:
            multi = 15

        total = ts + ps + rs + multi
        seg = segment_bucket(r, ph)

        out = dict(r)
        out["title_score"] = ts
        out["power_score"] = ps
        out["recency_score"] = rs
        out["multi_signup_boost"] = multi
        out["icp_score"] = total
        out["segment"] = seg
        out["ph_person_id"] = ph.get("person_id", "")
        out["ph_total_events"] = ph.get("total_events", "")
        out["ph_distinct_events"] = ph.get("distinct_events", "")
        out["ph_sessions"] = ph.get("sessions", "")
        out["ph_last_seen"] = ph.get("last_seen", "")
        out["ph_ev_app_builder"] = ph.get("ev_app_builder", "")
        out["ph_ev_execute_tool"] = ph.get("ev_execute_tool", "")
        out["ph_ev_eval_suite"] = ph.get("ev_eval_suite", "")
        out["ph_ev_mcp_apps"] = ph.get("ev_mcp_apps", "")
        out["ph_ev_servers_tab"] = ph.get("ev_servers_tab", "")
        out["ph_top_event"] = ph.get("top_event", "")
        scored.append(out)

    scored.sort(key=lambda x: (-x["icp_score"], -int(x.get("ph_total_events") or 0)))

    # Stable column order: put score cols first, then original
    priority_cols = [
        "icp_score", "segment", "title_score", "power_score", "recency_score", "multi_signup_boost",
        "email", "name", "Name", "Title", "Org", "Country", "plan",
        "signed_up", "last_active", "days_since_active",
        "ph_person_id", "ph_total_events", "ph_distinct_events", "ph_sessions", "ph_last_seen",
        "ph_ev_app_builder", "ph_ev_execute_tool", "ph_ev_eval_suite", "ph_ev_mcp_apps",
        "ph_ev_servers_tab", "ph_top_event",
        "LinkedIn URL", "LinkedIn", "Connections", "Num Followers", "Headline",
        "Summary", "Location Name", "domain", "_source",
    ]
    all_keys = set()
    for r in scored:
        all_keys.update(r.keys())
    extras = [k for k in all_keys if k not in priority_cols]
    fieldnames = priority_cols + sorted(extras)

    def write_csv(path, rows):
        with open(path, "w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
            w.writeheader()
            for r in rows:
                w.writerow(r)

    write_csv(OUT_ALL, scored)
    write_csv(OUT_TOP, scored[:100])

    by_seg = defaultdict(list)
    for r in scored:
        by_seg[r["segment"]].append(r)
    seg_rows = []
    for seg in ["power_user", "active_explorer", "stalled_onboarding", "dormant", "single_session"]:
        seg_rows.extend(by_seg.get(seg, []))
    write_csv(OUT_SEG, seg_rows)

    # Summary
    print(f"rows scored: {len(scored)}")
    print(f"  hot (>=70): {sum(1 for r in scored if r['icp_score'] >= 70)}")
    print(f"  warm (50–69): {sum(1 for r in scored if 50 <= r['icp_score'] < 70)}")
    print(f"  cool (<50): {sum(1 for r in scored if r['icp_score'] < 50)}")
    print("segments:")
    for seg, rows in sorted(by_seg.items(), key=lambda kv: -len(kv[1])):
        print(f"  {seg}: {len(rows)}")
    print(f"wrote: {OUT_ALL}")
    print(f"wrote: {OUT_TOP}")
    print(f"wrote: {OUT_SEG}")

    print("\ntop 10 preview:")
    for r in scored[:10]:
        print(f"  {r['icp_score']:3d}  {r['email']:<45}  {r.get('Title','')[:40]:<40}  {r.get('Org','')[:25]:<25}  {r['segment']}")


if __name__ == "__main__":
    main()
