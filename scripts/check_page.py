#!/usr/bin/env python3
"""Guard the hardening that the CSP and the threat model depend on.

Each check here corresponds to a claim made in SECURITY.md. If a claim stops
being true, this fails rather than the documentation quietly becoming a lie.
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
page = (ROOT / "index.html").read_text()
css = (ROOT / "assets" / "style.css").read_text()
js = {p.name: p.read_text() for p in sorted((ROOT / "assets").glob("*.js"))}

bad = []


def fail(msg):
    bad.append(msg)


# 1. the CSP must be present and must not have been loosened
csp = re.search(r'http-equiv="Content-Security-Policy"\s+content="([^"]+)"', page)
if not csp:
    fail("index.html has no Content-Security-Policy meta tag")
else:
    policy = csp.group(1)
    for banned in ("unsafe-inline", "unsafe-eval", "'*'", "data: script"):
        if banned in policy:
            fail(f"the CSP contains {banned!r}")
    for required in ("default-src 'none'", "script-src 'self'", "object-src 'none'",
                     "base-uri 'none'", "form-action 'none'"):
        if required not in policy:
            fail(f"the CSP no longer says {required!r}")
    hosts = set(re.findall(r"https?://[a-zA-Z0-9.:-]+", policy))
    if hosts - {"https://api.anthropic.com"}:
        fail(f"the CSP allows unexpected origins: {sorted(hosts - {'https://api.anthropic.com'})}")
    # frame-ancestors is silently ignored in a meta policy; keep it out so the
    # console stays clean and _headers stays the single place it is claimed
    if "frame-ancestors" in policy:
        fail("frame-ancestors does nothing in a meta CSP — it belongs in _headers only")

# 2. no inline script or style in the page (the CSP would block them anyway;
#    this catches the mistake at review time instead of at runtime)
if re.search(r"<script(?![^>]*\ssrc=)", page):
    fail("index.html has an inline <script>")
if re.search(r"<style[\s>]", page) or re.search(r'\sstyle="', page):
    fail("index.html has an inline style")

# 3. nothing may build DOM from a string
for name, src in js.items():
    for pattern, why in (
        (r"\.innerHTML\b", "innerHTML"),
        (r"\.outerHTML\b", "outerHTML"),
        (r"insertAdjacentHTML", "insertAdjacentHTML"),
        (r"document\.write", "document.write"),
        (r"\beval\s*\(", "eval()"),
        (r"new\s+Function\s*\(", "new Function()"),
        (r"\.srcdoc\b", "srcdoc"),
    ):
        for m in re.finditer(pattern, src):
            line = src[: m.start()].count("\n") + 1
            fail(f"assets/{name}:{line} uses {why}; build nodes and set textContent instead")

# 4. no third-party origin anywhere a browser would fetch from
ALLOWED = {"https://api.anthropic.com", "https://github.com"}
for label, text in [("index.html", page), ("assets/style.css", css)] + \
                   [(f"assets/{n}", s) for n, s in js.items()]:
    for host in re.findall(r"https?://[a-zA-Z0-9.-]+", text):
        if host not in ALLOWED:
            fail(f"{label} references the third-party origin {host}")

# 5. external links must not leak the referrer or hand over window.opener
app_src = js.get("app.js", "")
blank = len(re.findall(r'target:\s*"_blank"', app_src))
guarded = len(re.findall(r'rel:\s*"noopener noreferrer"', app_src))
if blank != guarded:
    fail(f"{blank} link(s) open a new tab but {guarded} set rel=noopener noreferrer")
if blank and not re.search(r'referrerpolicy:\s*"no-referrer"', app_src):
    fail("external links no longer set referrerpolicy=no-referrer")
if 'name="referrer" content="no-referrer"' not in page:
    fail("index.html no longer sets a no-referrer policy")

# 6. the API key must not be put somewhere that survives the tab
app = js.get("app.js", "")
if re.search(r"localStorage\.setItem\([^)]*apikey", app, re.I):
    fail("the API key is being written to localStorage; it belongs in sessionStorage")

if bad:
    print(f"{len(bad)} problem(s):", file=sys.stderr)
    for b in bad:
        print("  " + b, file=sys.stderr)
    sys.exit(1)
print("page hardening OK — CSP intact, no inline code, no HTML-from-string, no third-party origins")
