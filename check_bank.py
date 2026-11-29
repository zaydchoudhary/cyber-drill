#!/usr/bin/env python3
"""Validate bank.jsonl. Prints 'bank OK' and exits 0, or names every bad record and exits 1.

Run it after any edit to the bank, and always before writing the bank to the artifact.
"""
import json
import pathlib
import re
import sys
from collections import Counter

BANK = pathlib.Path(__file__).parent / "bank.jsonl"
TOPICS = {"soc", "cert", "itops", "net", "consult"}
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

errors, rows = [], []
for n, line in enumerate(BANK.read_text().splitlines(), 1):
    if not line.strip():
        continue
    try:
        rows.append((n, json.loads(line)))
    except json.JSONDecodeError as e:
        errors.append(f"line {n}: not valid JSON ({e.msg})")

def bad(n, qid, msg):
    errors.append(f"line {n} [{qid}]: {msg}")

seen = {}
for n, r in rows:
    qid = r.get("id", "?")
    if not isinstance(qid, str) or not re.fullmatch(r"[a-z]+-\d+", qid):
        bad(n, qid, "id must look like topic-001")
    if qid in seen:
        bad(n, qid, f"duplicate id, first seen on line {seen[qid]}")
    seen[qid] = n
    if r.get("topic") not in TOPICS:
        bad(n, qid, f"topic {r.get('topic')!r} is not one of {sorted(TOPICS)}")
    elif isinstance(qid, str) and not qid.startswith(r["topic"] + "-"):
        bad(n, qid, f"id prefix does not match topic {r['topic']!r}")
    if not isinstance(r.get("q"), str) or len(r.get("q", "")) < 15:
        bad(n, qid, "q is missing or too short")
    if r.get("tier") not in ("easy", "hard"):
        bad(n, qid, f"tier must be 'easy' or 'hard', got {r.get('tier')!r}")
    if not isinstance(r.get("concept"), str) or not 4 <= len(r.get("concept", "")) <= 60:
        bad(n, qid, "concept must be a short name (4-60 chars) of the idea being tested")
    if "difficulty" in r:
        bad(n, qid, "difficulty is gone; use tier")
    if not str(r.get("source", "")).startswith("http"):
        bad(n, qid, "source must be an http(s) URL")
    if not DATE.fullmatch(str(r.get("verified", ""))):
        bad(n, qid, "verified must be YYYY-MM-DD")
    if "addedOn" in r and not DATE.fullmatch(str(r["addedOn"])):
        bad(n, qid, "addedOn must be YYYY-MM-DD")

    if r.get("type") == "mc":
        ch = r.get("choices")
        if not isinstance(ch, list) or not 2 <= len(ch) <= 6:
            bad(n, qid, "mc needs 2-6 choices")
        elif len(set(ch)) != len(ch):
            bad(n, qid, "mc has duplicate choices")
        elif not isinstance(r.get("answer"), int) or not 0 <= r["answer"] < len(ch):
            bad(n, qid, f"answer must be an index into choices (0-{len(ch) - 1})")
        if not isinstance(r.get("explain"), str) or len(r.get("explain", "")) < 20:
            bad(n, qid, "mc needs an explain of real substance")
    elif r.get("type") == "fr":
        rub = r.get("rubric")
        if not isinstance(rub, list) or len(rub) < 4:
            bad(n, qid, "fr needs at least 4 rubric points")
        elif any(not isinstance(p, str) or len(p) < 10 for p in rub):
            bad(n, qid, "every rubric point must be a real sentence")
    else:
        bad(n, qid, f"type must be 'mc' or 'fr', got {r.get('type')!r}")

if errors:
    print(f"{len(errors)} problem(s) in {BANK}:", file=sys.stderr)
    for e in errors:
        print("  " + e, file=sys.stderr)
    sys.exit(1)

print(f"bank OK — {len(rows)} questions")
print("  topics:", dict(Counter(r["topic"] for _, r in rows)))
print("  types: ", dict(Counter(r["type"] for _, r in rows)))
print("  tiers: ", dict(Counter(r["tier"] for _, r in rows)))
for tier in ("easy", "hard"):
    for kind in ("mc", "fr"):
        pool = [r for _, r in rows if r.get("tier") == tier and r.get("type") == kind]
        if len(pool) < 5:
            print(f"  WARNING: only {len(pool)} {tier} {kind} questions — a session will repeat")
fresh = [r for _, r in rows if "addedOn" in r]
print(f"  {len(fresh)} added by refill, {len(rows) - len(fresh)} seed")
if len(rows) > 280:
    print(f"  WARNING: {len(rows)} questions is near the 256 KiB document cap — prune per refill.md")
