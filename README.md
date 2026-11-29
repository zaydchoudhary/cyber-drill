# Cyber Drill

Spaced-repetition practice for IT and cybersecurity interviews. Concept questions of the kind a
human interviewer actually asks, marked against a rubric, scheduled so the ones you get wrong come
back sooner. Plus a security brief that refreshes every morning.

**→ https://zaydchoudhary.github.io/cyber-drill/**

No account, no server, no tracking, no third-party anything. Your progress stays in your browser.

---

## What it is

**103 questions** across five areas — SOC and blue team, security concepts (ISC2 CC / Security+
ground), IT operations, networking, and consulting and supply chain — in two sets:

- **easy** — a definition or a single fact an interviewer opens with
- **hard** — reasoning, tradeoffs, and "walk me through", where there is no single right sentence

About half are multiple choice and half are written, because interviews are mostly spoken. Written
answers are marked point by point against a rubric. Every question carries the primary source it
came from (NIST, an RFC, MITRE ATT&CK, a vendor's own documentation) and the date that link was
last checked.

What it deliberately does **not** contain: questions about this month's CVE numbers, KB article
numbers or vendor advisories. That material goes in the brief. If a question would stop making
sense in six months, it does not belong in the bank.

### Scheduling

Leitner boxes. Each question sits in a box from 1 to 6; get it right and it moves up and waits
longer — 1, 2, 4, 8, 16, then 32 days — and get it wrong and it drops to box 1 and returns
tomorrow. A written answer counts as right at 60% of the rubric. Deliberately simpler than SM-2;
the intervals are in [`assets/logic.js`](assets/logic.js) and that file is what the tests run.

### The brief

A GitHub Actions job runs every morning, reads CISA, Krebs on Security, The Hacker News and
Bleeping Computer, and commits the day's items to `data/brief.json`. It needs no secrets and
costs nothing. If you add an `ANTHROPIC_API_KEY` repository secret, the same script also writes a
plain-English "why this matters" line, and the brief records which of the two produced it.

### Marking and the tutor

Marking yourself against the rubric needs nothing and works offline — it is the default, and it is
a perfectly good way to study.

For a graded verdict and a tutor that will explain a concept, hint without spoiling the answer,
and ask you the follow-up an interviewer would ask next, open **About** and paste an Anthropic API
key. It is held in that tab's session storage, it goes straight from your browser to
`api.anthropic.com`, and this site has no server that could see it. Read
[SECURITY.md](SECURITY.md) before you decide to do that.

## Run it yourself

```bash
git clone https://github.com/zaydchoudhary/cyber-drill.git
cd cyber-drill
python3 -m http.server 8000
```

Then open <http://localhost:8000>. Opening `index.html` straight off disk will not work: browsers
refuse `fetch` on `file://`, so the question set cannot load.

## Fork it for your own course

1. Fork, then **Settings → Pages → Source: Deploy from a branch → `main` / `/ (root)`**. The site
   is the repository root, so there is no build step and no deploy workflow to trust.
2. **Actions → enable workflows.** The brief starts refreshing the next morning.
3. Edit `bank.jsonl` — one JSON object per line, one question per object.
4. `python3 check_bank.py && python3 scripts/build_bank.py` — the first validates, the second
   regenerates `data/bank.json`, which is what the site actually loads. CI fails if you commit one
   without the other.

### A question looks like this

```json
{"id":"net-103","topic":"net","tier":"easy","type":"mc",
 "q":"NAT was introduced mainly to deal with IPv4 address exhaustion. What does it break?",
 "choices":["...","...","...","..."],"answer":0,
 "explain":"Why the right answer is right and the others are not.",
 "concept":"NAT and the end-to-end model",
 "source":"https://datatracker.ietf.org/doc/html/rfc3022",
 "sourceTitle":"RFC 3022, Traditional IP Network Address Translator",
 "verified":"2026-11-29"}
```

Written questions carry `"type":"fr"` and a `rubric` array of at least four points instead of
`choices`, `answer` and `explain`. `check_bank.py` enforces all of it — ids, duplicate ids, tiers,
topics, source URLs, date formats, choice counts, rubric length — and refuses to let a bad bank
reach the site.

## Layout

```
index.html              the page; no inline script, no inline style
assets/logic.js         scheduling and queue selection — the only logic worth testing
assets/app.js           everything else: views, marking, tutor, storage
assets/style.css        the whole design
bank.jsonl              source of truth for questions
check_bank.py           validator; CI runs it on every push
data/bank.json          built from bank.jsonl, fetched by the page
data/brief.json         rewritten every morning by the daily workflow
scripts/build_bank.py   bank.jsonl -> data/bank.json
scripts/fetch_brief.py  feeds -> data/brief.json
scripts/build_artifact.py  inlines everything into one file, for Claude artifacts
test/test_logic.js      node test/test_logic.js — no dependencies
refill.md               the daily curation procedure
```

## Checks

```bash
python3 check_bank.py        # the bank is well formed
node test/test_logic.js      # boxes, intervals, tier filter, queue ordering
python3 scripts/build_bank.py
```

CI runs all three on every push, plus a guard that fails the build if an inline script, an inline
style, a third-party origin, or a call to `innerHTML` ever appears.

## Accuracy

Every question cites a primary source and records when that link was last checked. If one is
wrong, press **Flag as wrong** and then
[open an issue](https://github.com/zaydchoudhary/cyber-drill/issues) — it gets re-read against the
source and fixed or removed. The daily curation rules are in [refill.md](refill.md).

Corrections are the most useful contribution. A pull request that fixes a question and cites the
source will be taken over one that adds ten unsourced ones.

## Licence

[MIT](LICENSE). The questions are written to be reused — take them for your own course or club.
