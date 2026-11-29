# Contributing

The most valuable contribution is a **correction**. If a question is wrong, misleading or out of
date, open an issue or a pull request that says what is wrong and cites the source.

## Adding a question

Questions go in `bank.jsonl`, one JSON object per line. Before you write one, check it against the
rule that governs this bank:

> **If the question would stop making sense in six months, or needs a CVE number, KB number,
> advisory name or date to be answerable, it does not belong here.** That material belongs in the
> brief.

Then:

- Pick the `tier` honestly. `easy` is a definition an interviewer opens with; `hard` is reasoning,
  tradeoffs or "walk me through".
- Cite a **primary** source — NIST, an RFC, MITRE ATT&CK, a vendor's own documentation — rather
  than a news article about one, and read the page before you cite it.
- `concept` is the name of the idea in 4 to 60 characters. It is shown as "Review: …" and used in
  the weakest-concepts list, so make it a name, not a restatement of the question.
- Multiple choice: distractors must be plausible and unambiguously wrong. If two options are
  defensible, rewrite the question.
- Written: at least four rubric points, each one a thing an interviewer could tick off.

Then run, and include the regenerated `data/bank.json` in your commit:

```bash
python3 check_bank.py
python3 scripts/build_bank.py
node test/test_logic.js
```

## Changing the page

No inline scripts, no inline styles, no third-party scripts, styles or fonts, and no `innerHTML`.
CI fails on all of them. Build nodes and set `textContent`; see the top of `assets/app.js` for why.
