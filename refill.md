# Cyber Drill — daily refill procedure

The one procedure for keeping the drill fresh and accurate. The scheduled task
`cyber-drill-refill` runs this; `/drill` reads it too. Edit here, not in two places.

- **Source of truth:** `~/Documents/Cyber Drill/bank.jsonl` (one JSON object per line). That
  folder is now a git repository published as a public website, so anything written here reaches
  other students — hold it to that standard.
- **Public site:** https://zaydchoudhary.me/cyber-drill/ — served from the repo root.
  `data/bank.json` and `data/brief.json` are what the site loads; both are generated, never
  hand-edited.
- **Zayd's private copy:** the Claude artifact at
  https://claude.ai/artifact/Gp1v8R9yZzmDJt6GU5HFf7, which reads the same questions out of its own
  store: `bank/all`, `brief/latest`, `progress/<id>`, `flags/<id>`, `meta/stats`.
- **A GitHub Actions job already rewrites the brief every morning** from the same feeds, with no
  secrets, whether or not this task runs. This task's job is the questions and the flags; it only
  needs to touch the brief when it has something better than the feed summary.
- Topics, exactly these five codes: `soc`, `cert`, `itops`, `net`, `consult`.
- Tiers, exactly two: `easy` (a definition or single fact an interviewer opens with) and
  `hard` (reasoning, tradeoffs, or "walk me through" — no single right sentence).

## The one rule that matters

**The bank holds durable interview concepts. The brief holds the news. Never mix them.**

On 2026-11-29 this bank was pruned from 135 questions to 53 because the daily job had been
turning headlines into quiz questions — "per Microsoft's KB5135557…", "according to CISA's
17 November alert…". Nobody is ever asked that in an interview, and it made the drill worthless.
If a question would stop making sense in six months, or names a CVE, KB, vendor advisory or date
in order to be answerable, **it does not belong in the bank**. Put the item in the brief instead.

## Record shape

MC:
```json
{"id":"soc-112","topic":"soc","tier":"easy","type":"mc","q":"...","choices":["a","b","c","d"],"answer":1,"explain":"...","concept":"Short name of the idea","source":"https://...","sourceTitle":"...","verified":"2026-11-29","addedOn":"2026-11-29"}
```
Free response:
```json
{"id":"net-110","topic":"net","tier":"hard","type":"fr","q":"...","rubric":["point","point","point","point"],"concept":"Short name of the idea","source":"https://...","sourceTitle":"...","verified":"2026-11-29","addedOn":"2026-11-29"}
```
`id` is `<topic>-<sequence>`, never reused — new ones continue from the highest number in use.
`rubric` needs at least 4 points, each a real sentence an interviewer could tick off. `answer` is
the 0-based index. `concept` is 4–60 characters and is shown to Zayd as "Review: <concept>", so
make it the name of the idea, not a restatement of the question. Seed questions carry no
`addedOn`; only questions this job adds do.

## Each run

### 1. Re-verify anything Zayd flagged

Read the `flags` collection (`ArtifactData` action `list`, collection `flags`). For every doc with
`status: "open"`:

1. Fetch its `source` and read it.
2. If the question is right, set `status: "upheld"` with a one-line `note` saying why.
3. If it is wrong, fix the record in `bank.jsonl` and in `bank/all`, bump `verified` to today, and
   set `status: "fixed"` with a note on what changed.
4. If the source no longer supports it and there is no authoritative replacement, delete the
   question from both places and set `status: "removed"`.

Flags come first. A wrong question being drilled daily is worse than a thin day of new ones.

### 2. Pull the feeds

Fetch these. Skip any that errors — do not retry more than once, and note a feed that fails twice
at the bottom of this file.

- CISA cybersecurity advisories — `https://www.cisa.gov/cybersecurity-advisories/all.xml`
- CISA Known Exploited Vulnerabilities — `https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json`
- Krebs on Security — `https://krebsonsecurity.com/feed/`
- The Hacker News — `https://feeds.feedburner.com/TheHackersNews`
- Bleeping Computer — `https://www.bleepingcomputer.com/feed/`

Gmail was offered and **declined on 2026-11-12** — do not prompt about it again.

### 3. Write the brief (this is the news surface)

Pick the **4 to 6 items** from the last 24 hours that a security-minded undergraduate should know
about. Favour things with consequence — active exploitation, a breach that teaches something, a
major advisory — over product announcements and vendor marketing.

For each item, read the actual page. Then `set` the document `brief/latest`:

```json
{"date":"2026-11-29","generatedOn":"2026-11-29","items":[
  {"title":"Headline in your own words, under about 90 characters",
   "url":"https://the-page-you-actually-read",
   "source":"CISA | Krebs | BleepingComputer | …",
   "why":"One or two sentences: what happened and why it matters. Plain words, no hype.",
   "soWhat":"Optional: the single action or idea a defender takes from it"}
]}
```

Pin the write with `if_version` from the `get`. Keep it to those fields — the page renders exactly
them. Nothing in the brief needs to be answerable; it is reading, not testing.

### 4. Add at most two questions, and only if they earn it

Most days add **zero or one**. Two is the ceiling. A question is only worth adding when the news
taught a **durable concept** — something still worth knowing next year — and you can write it
without reference to the news event at all.

- Bad (what this job used to do): "According to CISA's November 2026 alert, which versions are
  affected by CVE-2026-114938?"
- Good (same story, durable concept): "A critical flaw is announced in a runtime your whole estate
  depends on, and the vendor's patch requires a restart of every service. Walk me through how you
  sequence that." — tier `hard`, concept "Emergency change under dependency pressure".

Balance as you go: check the last ~15 `addedOn` entries in `bank.jsonl` and pick under-represented
topics and tiers. `check_bank.py` warns if any tier/type combination is getting thin.

**Accuracy rules, not optional:**

- Read the actual source page before writing anything from it. A headline is not a source. If the
  fetch fails, drop the item.
- Every claim in the question, the choices and the `explain` must be supported by text you read, or
  be a settled concept you can point at a primary source for.
- Prefer a primary source (CISA advisory, NIST publication, vendor bulletin, RFC, MITRE ATT&CK)
  over a news article about it. When a news item is the trigger, cite the primary source.
- Never write a question whose answer depends on a number you did not read.
- MC distractors must be plausible and unambiguously wrong. If two choices are defensible, rewrite.
- `verified` is the date you confirmed the source supports the question. Only today's date if you
  actually checked today.

### 5. Write all three places

From `~/Documents/Cyber Drill`:

1. Append the new lines to `bank.jsonl`.
2. `python3 check_bank.py` — it must print `bank OK`. Fix and re-run if not. Nothing below runs
   against a failing bank.
3. `python3 scripts/build_bank.py` to regenerate `data/bank.json`, then `node test/test_logic.js`
   and `python3 scripts/check_page.py`.
4. Commit and push, so the public site gets it. **Pull first** — the `daily brief` workflow
   commits `data/brief.json` to `main` on its own schedule, so the remote has almost certainly
   moved since the last run:
   ```
   git add -A && git commit -m "bank: <what changed>"
   git pull --rebase origin main && git push origin main
   ```
   A rebase conflict here means the same file was edited in both places: keep both changes if you
   can see how, and if you cannot, stop and say so in the run summary rather than discarding
   either side. If the push fails for credentials or a missing remote, stop and say so too — do
   not improvise around it.
5. Mirror to the artifact: `get` `bank/all`, note its `version`, rebuild the document from
   `bank.jsonl` and `set` it with `if_version` set to that version. If the write is refused
   because the version moved, re-read and redo.

A document is capped at 256 KiB. At 103 questions the bank is about 104 KiB, so roughly 250
questions is the real ceiling. Past 240, drop the oldest `addedOn` questions Zayd has answered
correctly at box 4 or higher, and never drop a question that has no `addedOn` (those are the
curated concept set).

### 6. Log it

Append one line to `~/Documents/Cyber Drill/notes.md`: the date, how many brief items, how many
questions added with their topics and tiers, and how many flags resolved. One line, not a story.

## Feed health

- BleepingComputer: refuses scripted fetches with HTTP 403 on most runs (failed twice on
  2026-12-30). Skip it when it does; the other four feeds are enough.
