#!/usr/bin/env python3
"""Inline index.html + assets into one file for publishing as a Claude artifact.

The artifact runtime wants a single page with no doctype, html, head or body
tags, and it reads its questions from the artifact's own store rather than from
data/bank.json. Same CSS, same app: one source of truth, two outputs.
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "build" / "artifact.html"

page = (ROOT / "index.html").read_text()
css = (ROOT / "assets" / "style.css").read_text()
logic = (ROOT / "assets" / "logic.js").read_text()
app = (ROOT / "assets" / "app.js").read_text()

body = re.search(r"<body>(.*)</body>", page, re.S)
if not body:
    sys.exit("index.html has no <body>")
markup = body.group(1)
markup = re.sub(r'\s*<script src="[^"]+"></script>', "", markup)
markup = re.sub(r'\s*<a class="skip-link".*?</a>', "", markup, flags=re.S)

for name, src in (("logic.js", logic), ("app.js", app)):
    if "</script" in src:
        sys.exit(f"{name} contains a closing script tag and cannot be inlined")

OUT.parent.mkdir(exist_ok=True)
OUT.write_text(
    "<title>Cyber Drill</title>\n"
    '<meta name="claude:viewport-fit-sides" content="cover">\n'
    f"<style>\n{css}</style>\n"
    f"{markup.strip()}\n"
    f"<script>\n{logic}\n{app}</script>\n"
)
print(f"wrote build/artifact.html — {OUT.stat().st_size // 1024} KiB")
