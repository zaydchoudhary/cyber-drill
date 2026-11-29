#!/usr/bin/env python3
"""bank.jsonl -> site/data/bank.json.

Run after editing the bank. Validates first and refuses to write a bad bank,
because the output is what every reader of the site downloads.
"""
import json
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "bank.jsonl"
OUT = ROOT / "data" / "bank.json"

check = subprocess.run([sys.executable, str(ROOT / "check_bank.py")],
                       capture_output=True, text=True)
sys.stdout.write(check.stdout)
sys.stderr.write(check.stderr)
if check.returncode != 0:
    sys.exit("refusing to build: the bank does not validate")

rows = [json.loads(line) for line in SRC.read_text().splitlines() if line.strip()]
rows.sort(key=lambda r: (r["topic"], r["id"]))
doc = {
    "generated": __import__("datetime").date.today().isoformat(),
    "count": len(rows),
    "questions": rows,
}
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n")
print(f"wrote {OUT.relative_to(ROOT)} — {len(rows)} questions, {OUT.stat().st_size // 1024} KiB")
