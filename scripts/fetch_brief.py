#!/usr/bin/env python3
"""Build site/data/brief.json from public security feeds.

Runs in CI on a schedule with no secrets and no third-party packages. If
ANTHROPIC_API_KEY is present it also asks a model to write the plain-English
"why it matters" line; without it the feed's own summary is used and the brief
says so. It never invents a fact that is not in the feed.

Hardening notes, since this output is rendered to every reader:
  * only the hosts in FEEDS are fetched — the URL in a feed item is kept as
    data and never followed
  * item links are kept only if they parse as http(s); everything else is
    dropped rather than rendered
  * all text is stripped of markup and length-capped before it is written
  * the page renders these fields as text nodes, never as HTML
"""
from __future__ import annotations

import datetime
import html
import json
import os
import pathlib
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

OUT = pathlib.Path(__file__).resolve().parent.parent / "data" / "brief.json"
UA = "cyber-drill-brief/1.0 (+https://github.com/zaydchoudhary/cyber-drill)"
WANT = 6
MAX_AGE_DAYS = 7  # a weekly publisher like Krebs still gets a look
TIMEOUT = 25

FEEDS = [
    ("CISA", "https://www.cisa.gov/cybersecurity-advisories/all.xml"),
    ("Krebs on Security", "https://krebsonsecurity.com/feed/"),
    ("The Hacker News", "https://feeds.feedburner.com/TheHackersNews"),
    ("BleepingComputer", "https://www.bleepingcomputer.com/feed/"),
]

# Items whose only content is marketing. Matched on the title, case-insensitively.
NOISE = re.compile(
    r"\b(black friday|cyber monday|deal[s]?\b|discount|coupon|% off|percent off|"
    r"webinar|sponsored|giveaway|launches|announces availability|now available|"
    r"partners with|appoints|names? new (ceo|cto|ciso))\b",
    re.I,
)

TAGS = re.compile(r"<[^>]+>")
WS = re.compile(r"\s+")


def clean(raw: str, cap: int = 420) -> str:
    """Markup out, entities decoded, whitespace collapsed, length capped."""
    text = WS.sub(" ", html.unescape(TAGS.sub(" ", raw or ""))).strip()
    # a second unescape catches feeds that double-encode, then re-strip
    text = WS.sub(" ", TAGS.sub(" ", html.unescape(text))).strip()
    text = "".join(ch for ch in text if ch == "\n" or ord(ch) >= 32)
    if len(text) > cap:
        cut = text[:cap].rsplit(" ", 1)[0]
        text = cut + "…"
    return text


def safe_link(raw: str) -> str | None:
    try:
        u = urllib.parse.urlparse((raw or "").strip())
    except ValueError:
        return None
    if u.scheme not in ("http", "https") or not u.netloc:
        return None
    return urllib.parse.urlunparse(u)


def get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/xml,text/xml,*/*"})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        return r.read(4_000_000)


def when(block: ET.Element) -> datetime.date | None:
    for tag in ("pubDate", "published", "updated", "{http://purl.org/dc/elements/1.1/}date"):
        node = block.find(tag)
        if node is None or not (node.text or "").strip():
            continue
        raw = node.text.strip()
        for fmt in ("%a, %d %b %Y %H:%M:%S %z", "%a, %d %b %y %H:%M:%S %z",
                    "%a, %d %b %Y %H:%M:%S %Z", "%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%dT%H:%M:%SZ"):
            try:
                return datetime.datetime.strptime(raw, fmt).date()
            except ValueError:
                pass
        m = re.search(r"(\d{4})-(\d{2})-(\d{2})", raw)
        if m:
            return datetime.date(*(int(g) for g in m.groups()))
    return None


def harvest() -> tuple[list[dict], list[str]]:
    items: list[dict] = []
    broken: list[str] = []
    today = datetime.date.today()
    for source, url in FEEDS:
        try:
            root = ET.fromstring(get(url))
        except (urllib.error.URLError, urllib.error.HTTPError, ET.ParseError, OSError, ValueError) as e:
            broken.append(f"{source}: {type(e).__name__}")
            continue
        blocks = root.iter("item")
        for block in blocks:
            title = clean("".join(block.itertext()) if False else (block.findtext("title") or ""), 150)
            if not title or NOISE.search(title):
                continue
            href = safe_link(block.findtext("link") or "")
            if not href:
                continue
            date = when(block)
            if date and (today - date).days > MAX_AGE_DAYS:
                continue
            summary = clean(block.findtext("description") or block.findtext(
                "{http://purl.org/rss/1.0/modules/content/}encoded") or "", 400)
            items.append({
                "title": title,
                "url": href,
                "source": source,
                "date": date.isoformat() if date else "",
                "why": summary,
            })
    # newest first, then interleave sources so one feed cannot fill the brief
    items.sort(key=lambda i: i["date"], reverse=True)
    picked: list[dict] = []
    seen_titles: set[str] = set()
    while len(picked) < WANT:
        took = False
        for source, _ in FEEDS:
            if len(picked) >= WANT:
                break
            for i, it in enumerate(items):
                if it["source"] != source:
                    continue
                key = re.sub(r"[^a-z0-9 ]", "", it["title"].lower())[:60]
                if key in seen_titles:
                    items.pop(i)
                    continue
                seen_titles.add(key)
                picked.append(items.pop(i))
                took = True
                break
        if not took:
            break
    return picked, broken


def enrich(items: list[dict]) -> bool:
    """Optional: rewrite 'why' in plain words and add a takeaway. Needs a key."""
    key = os.environ.get("ANTHROPIC_API_KEY", "").strip()
    if not key or not items:
        return False
    payload = {
        "model": os.environ.get("BRIEF_MODEL", "claude-sonnet-5-5"),
        "max_tokens": 2000,
        "system": "You summarise security news for a cybersecurity undergraduate. Use only the "
                  "information given to you; never add a detail that is not there, and if a summary is "
                  "too thin to explain, say what happened and stop. Plain words, no hype, no vendor "
                  "marketing language.",
        "messages": [{
            "role": "user",
            "content": "For each item, write:\n"
                       "  why: one or two sentences on what happened and why it matters\n"
                       "  soWhat: one short sentence on the idea or action a defender takes from it\n\n"
                       "Reply with JSON only: {\"items\":[{\"i\":0,\"why\":\"...\",\"soWhat\":\"...\"}]}\n\n"
                       + json.dumps([{"i": n, "title": it["title"], "source": it["source"],
                                      "summary": it["why"]} for n, it in enumerate(items)]),
        }],
    }
    req = urllib.request.Request(
        "https://api.anthropic.com/v1/messages",
        data=json.dumps(payload).encode(),
        headers={"content-type": "application/json", "x-api-key": key,
                 "anthropic-version": "2023-06-01", "User-Agent": UA},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            body = json.loads(r.read(2_000_000))
    except Exception as e:                                   # noqa: BLE001 - never fail the run over this
        print(f"enrichment skipped: {type(e).__name__}", file=sys.stderr)
        return False
    text = "".join(b.get("text", "") for b in body.get("content", []) if b.get("type") == "text")
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < start:
        print("enrichment skipped: no JSON in the reply", file=sys.stderr)
        return False
    try:
        out = json.loads(text[start:end + 1])
    except json.JSONDecodeError:
        print("enrichment skipped: unparseable JSON", file=sys.stderr)
        return False
    touched = False
    for row in out.get("items", []):
        n = row.get("i")
        if not isinstance(n, int) or not 0 <= n < len(items):
            continue
        if row.get("why"):
            items[n]["why"] = clean(str(row["why"]), 420)
        if row.get("soWhat"):
            items[n]["soWhat"] = clean(str(row["soWhat"]), 200)
        touched = True
    return touched


def main() -> int:
    items, broken = harvest()
    if not items:
        print("no usable items were fetched; leaving the existing brief in place", file=sys.stderr)
        for b in broken:
            print("  feed failed — " + b, file=sys.stderr)
        return 1
    source_note = "feeds + model" if enrich(items) else "feeds"
    doc = {
        "date": datetime.date.today().isoformat(),
        "generatedOn": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "generatedBy": source_note,
        "items": items,
    }
    if broken:
        doc["feedsUnavailable"] = broken
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n")
    print(f"wrote {OUT.name}: {len(items)} items ({source_note})"
          + (f"; {len(broken)} feed(s) unavailable" if broken else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
