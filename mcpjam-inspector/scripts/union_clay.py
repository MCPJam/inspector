#!/usr/bin/env python3
"""Union + dedupe the two Clay enriched CSVs by email. Larger file wins on
column overlap, but we fill blank cells from the other file when possible."""
import csv
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
F_LARGE = ROOT / "clay_1273_enriched.csv"
F_SMALL = ROOT / "Clay_initial_416_enriched.csv"
OUT = ROOT / "clay_union.csv"

def load(path):
    with open(path) as fp:
        return list(csv.DictReader(fp))

large = load(F_LARGE)
small = load(F_SMALL)

# unified column order: large cols first, then any extras from small
cols = list(large[0].keys())
for k in small[0].keys():
    if k not in cols:
        cols.append(k)

by_email = {}
src = {}

def norm_email(e):
    return (e or "").strip().lower()

# large first (wins)
for r in large:
    e = norm_email(r.get("email"))
    if not e:
        continue
    row = {c: r.get(c, "") for c in cols}
    by_email[e] = row
    src[e] = {"large"}

# merge small: fill blanks, record provenance
added = 0
merged_fills = 0
for r in small:
    e = norm_email(r.get("email"))
    if not e:
        continue
    if e not in by_email:
        row = {c: r.get(c, "") for c in cols}
        by_email[e] = row
        src[e] = {"small"}
        added += 1
    else:
        row = by_email[e]
        for c in cols:
            v = r.get(c, "")
            if v and not row.get(c):
                row[c] = v
                merged_fills += 1
        src[e].add("small")

for e, row in by_email.items():
    row["_source"] = "+".join(sorted(src[e]))

cols_out = cols + ["_source"]
with open(OUT, "w", newline="") as fp:
    w = csv.DictWriter(fp, fieldnames=cols_out)
    w.writeheader()
    for row in by_email.values():
        w.writerow(row)

print(f"large rows:      {len(large)}")
print(f"small rows:      {len(small)}")
print(f"union unique:    {len(by_email)}")
print(f"added from small:{added}")
print(f"blank fills:     {merged_fills}")
print(f"wrote:           {OUT}")
# quick provenance histogram
from collections import Counter
print("source breakdown:", Counter(r["_source"] for r in by_email.values()))
