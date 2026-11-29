# Security

This is a static study site with no backend, no accounts and no database. That rules out most of
the usual web vulnerabilities by construction, and it leaves a small number of real ones. This
file is honest about both, because a security tool that overstates its own hardening is teaching
the wrong lesson.

## Reporting

Open a [security advisory](https://github.com/zaydchoudhary/cyber-drill/security/advisories/new),
or an issue if it is not sensitive. There is no bounty. Wrong *answers* are also worth reporting —
see the accuracy section in the README.

## What the threat model actually is

There is no server, no session, no cookie and no personal data. So there is nothing to attack with
SQL injection, CSRF, session fixation, IDOR or privilege escalation — those need state on a server
and there is none. What is left:

### 1. Untrusted content rendered into the page

`data/brief.json` is built from public RSS feeds. Feed content is attacker-influenced: anyone who
can publish to a feed, or compromise a publisher, controls strings this site displays.

- Every node is created with `createElement` and filled with `textContent`. The string
  `<img src=x onerror=...>` from a feed renders as that literal text. There is no `innerHTML`,
  `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval` or `new Function` anywhere in
  `assets/`, and CI fails the build if one appears.
- Link targets are parsed with `URL()` and dropped unless the scheme is `http` or `https`, so a
  `javascript:` or `data:` URL in a feed never becomes an href.
- The fetcher strips markup, decodes entities twice (feeds double-encode), removes control
  characters and caps every field's length before writing.
- The fetcher only requests the four hosts hard-coded in `FEEDS`. A URL found *inside* a feed is
  stored as data and never followed.

### 2. Content Security Policy

```
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:;
connect-src 'self' https://api.anthropic.com; form-action 'none'; base-uri 'none';
object-src 'none'; manifest-src 'self'
```

No `unsafe-inline` and no `unsafe-eval`, which is only possible because there is no inline script
or style in the page — CI enforces that. `api.anthropic.com` is in `connect-src` solely for the
optional key below; remove it from `index.html` if you are not using that feature and the page
can then talk to nothing but its own origin.

**Known gap:** GitHub Pages cannot send response headers, so the policy is delivered in a `<meta>`
tag. `frame-ancestors` is ignored in a meta policy, so on Pages this site can be framed. With no
cookies, no session and no state-changing action, clickjacking has nothing to steal or trigger
here — but it is a gap, not a non-issue. [`_headers`](_headers) carries the full header set,
including `frame-ancestors`, `X-Frame-Options`, `Permissions-Policy` and HSTS, for anyone who
deploys to a host that reads it.

### 3. The optional API key

The tutor and automatic marking need a model. Rather than run a proxy — which would mean a server,
somebody else's bill, and abuse to manage — the site lets you supply your own Anthropic key.

- It is kept in `sessionStorage`, not `localStorage`: it is gone when the tab closes and it is
  never written to disk.
- Requests go from your browser directly to `api.anthropic.com`. There is no server here, so no
  server here can log it.
- **Any API key in a browser is exposed to anything that can execute script on the page.** The
  measures above exist to make that "nothing", but the honest statement is that a key in a browser
  is weaker than a key on a server. Use a key scoped to this, watch the spend, revoke on doubt.
- Marking yourself against the rubric needs no key at all and is the default.

### 4. The repository and its workflows

For a static site, CI *is* production: whoever can push can change what every reader runs.

- `actions/checkout` is pinned to a commit SHA, not a moving tag.
- There are no other actions and no npm or pip dependencies — nothing in the supply chain to
  compromise.
- `ci.yml` runs with `permissions: contents: read`.
- `daily-brief.yml` has `contents: write` because it must commit the brief, and nothing else. It
  touches exactly one file.
- `ANTHROPIC_API_KEY` is optional; without it the daily job still works.

If you fork this, turn on branch protection and require the `check` workflow. That is the control
that matters most here, far more than anything in the page.

### 5. What a reader stores

Progress and the tier choice live in `localStorage` under `cyberdrill.*` keys. No cookies, no
analytics, no beacons, no fonts or scripts fetched from anyone else, so there is nothing to
correlate you with. Importing a progress file validates every field — box numbers are range
checked, dates are pattern matched, unknown question ids are dropped — so a hand-edited file
cannot inject anything; the worst it can do is give you a wrong revision schedule.

## Deliberate non-goals

- **Answers are in the client.** It is a study tool, not an exam. `data/bank.json` contains every
  answer and anyone can read it. That is fine, and pretending otherwise would be security theatre.
- **No integrity check on `data/*.json`.** They are served from the same origin as the page; if an
  attacker can change them they can change `app.js` too, so a hash would prove nothing.
