---
name: vibeward
description: Scan a deployed URL or a code folder for exposed secrets, open Supabase Row-Level Security, Firebase exposure and insecure backends — plus SEO, metadata and AI visibility on a live site. Deterministic, with no LLM call anywhere. Use when the user asks to audit, scan, check or review an app, a website or a repo for security problems, when they mention a leaked key, service_role or RLS, or right after a deploy. Detects and reports only; it never fixes what it finds.
---

<!-- vibeward v0.8.5 — regenerate with `npx vibeward@latest init` -->

# vibeward — audit a deployed site and report what it finds

vibeward is a deterministic scanner: it detects, you report. Never the other way round.
You do not decide whether a tag, a file or a header is missing — vibeward does, and it is
the only thing allowed to say so. If it is not in the report, it is not a finding.

**Your job is to tell the user what is wrong. It is not to make it go away.** vibeward is a
detector, not a repair tool, and so are you while you are using it. A scan that ends in a
report the user understands is a complete success — not a step on the way to one.

**You do not fix anything on your own initiative.** Not the security findings, not the website
ones, not the one-line mechanical ones. A scan ends in a report, not in edits nobody asked for.
If the user then asks you to fix a specific finding, that is their decision about their own
code: do it as a separate task, show what you changed, and say what the change does not undo
(see §5). Findings ship without a
`fix` field and without an `autofix` field on purpose: there is no work order here to carry
out, only a `why` written for a person to read.

## 1. Scan

A deployed site, from the outside:

```bash
npx vibeward@latest <url> --passive --json --stdout --out .vibeward/reports/vibeward-report.md --yes
```

The code, from the inside — run this **before** a deploy, because it sees what a URL scan
cannot: secrets committed to the repo, a checked-in `.env`, migrations that create tables
without RLS, `USING (true)` policies and `SECURITY DEFINER` functions:

```bash
npx vibeward@latest scan <folder> --json --stdout --out .vibeward/reports/vibeward-code-report.md
```

Use both when you have both. A leaked `service_role` key is usually visible in the repo long
before it is visible in a bundle.

`--stdout` puts the JSON payload on stdout and every human-facing line on stderr, so
stdout parses cleanly. `--out` writes the full formatted report as markdown — that file is
the deliverable for the human, and without the flag it is built and thrown away.

Most of a scan is a browser: the page, its bundles, the crawl, the headers, the
plain-HTTP address. None of that asks anything. vibeward stops and asks exactly once, and
only if it finds a Supabase or Firebase backend in the bundles, because reading rows out
of a data API is the part a visitor never does. `--yes` answers that question in advance,
and `--passive` skips those probes altogether — which is why `--passive` is the default here.

**Do not pass `--yes` on your own.** It pre-authorizes reading live data out of somebody
else's database. It needs the user to say, in this conversation, that they own the target
or were hired to audit it. A URL merely appearing in the conversation is not authorization:
if the user says "check out competitor.com", scan it passively or ask. Re-run with `--yes`
only after they confirm.

Reports go under `.vibeward/reports/`, which ignores itself in git, so a `git add .` cannot
pick them up. Keep them there: a report names where the app is exposed, and in a public
repository it is a map. Never pass `--out` to a path git tracks, and never commit a report on
your own. If the user explicitly asks to commit one, tell them first what it exposes.

### Exit codes

- **`0`** — the scan ran. There may still be findings, and usually there are.
- **`2`** — the scan ran and found critical **security** findings. Not a broken run: the
  payload is on stdout exactly as with `0`. Read it, do not retry the command.
- **`1`** — the scan itself failed. There is no payload. See section 2.

## 2. When the scan does not come back

A scanner that could not reach the site has found nothing — it has not found *nothing*.
Those are different results and only one of them is reportable. Say which one happened,
in plain words, and stop:

- **DNS failure, connection refused, timeout** — the URL may be wrong, private, not
  deployed yet, or behind a VPN. Ask the user which. Do not try variations of the domain
  on your own; guessing hostnames is scanning machines nobody authorized.
- **`401` / `403` on everything** — the site is behind auth or a WAF. A passive scan of a
  login wall legitimately reports almost nothing. Say so explicitly, or the empty report
  reads as a clean bill of health.
- **Heavy client-side rendering** — the scan reads what the server sends. If the HTML is
  an empty `<div id="root">`, that is itself a finding vibeward reports, not a scan error.
- **The command is missing or the network is down** — report the failure. Do not fall back
  to `curl`, `WebFetch` or reading the repo and calling the result an audit.

Retry once if it looks transient. After that, report the failure and let the user decide.
Never substitute your own reading of a page for a scan that did not run.

## 3. Report — this is the deliverable

Write the summary in chat and point at the report file for the detail. The whole
value of a deterministic scanner is that the numbers are not yours, so do not launder
them through your own judgement:

- **Lead with `impact`, not with the count.** "Anyone can read every row of `profiles`"
  lands; "3 high, 6 medium" does not.
- **Quote `evidence` verbatim.** It holds the real numbers, the real URLs, the real key
  prefix. Paraphrasing it is how a finding quietly loses its proof.
- **Never restate a severity in your own words.** If vibeward says critical, it is
  critical — you do not get to call it "worth looking at eventually".
- **List the affected pages** from `meta.pages` instead of saying "several pages".
- **List every place of a grouped finding.** One with `instances` fired in `meta.count`
  places; name each one from that list, not just the first.
- **Report what was silenced.** Anything in `suppressed` was hidden by a config file, with
  a `reason`. A user reading a clean report deserves to know what is not in it.
- **Report what was never checked.** `coverage.notEvaluated` is the list of things this run
  did not look at, each with the reason. Say it in the same breath as the result, not as a
  footnote — see section 4.
- **Do not pad.** If there are no findings, that is one sentence, not a page of reassurance.

The payload:

```json
{
  "schemaVersion": 6,
  "verdict": "...",
  "counts":    { "critical": 0, "high": 1, "medium": 2, "low": 3 },
  "webCounts": { "critical": 0, "high": 2, "medium": 6, "low": 2 },
  "fingerprint": { "score": 9, "total": 12, "signals": ["..."] },
  "findings": [{ "id": "...", "kind": "web", "severity": "high", "evidence": "..." }],
  "coverage": {
    "complete": false,
    "checked":       [{ "id": "http_headers",  "detail": "..." }],
    "notEvaluated":  [{ "id": "supabase_rls",  "detail": "--passive: ... never read" }],
    "notApplicable": [{ "id": "firebase_rules", "detail": "no Firebase config found" }],
    "webChecks": { "checked": [], "notEvaluated": [], "notApplicable": [] }
  }
}
```

Every finding carries `id`, `label`, `severity`, `evidence` (the real numbers), `impact`
(what it costs the business) and `why` (what it is and what a correct one looks like).
`meta.pages` lists the URLs affected. A rule that fired in many places is one finding:
`meta.count` says how many, and `instances` gives each place its own `id`, `label`, `source`
and `evidence`; the finding's own `source` and `evidence` are the first place's.
There is no `fix` and no `autofix` — see the top of this file.

## 4. An empty findings list is not a clean bill of health

`findings: []` has two meanings and the payload tells you which one you are holding.
Check `coverage` **before** you write the word "clean", "secure" or "no issues":

- **`coverage.complete: true`** — every security check this run could make, it made. An
  empty list means those checks passed. Say so plainly.
- **`coverage.complete: false`** — something was skipped. Everything in
  `coverage.notEvaluated` was **not looked at**, and you may not draw any conclusion about
  it, in either direction. Name what was skipped and why, in the summary itself.

The common case is the one that matters most: a `--passive` scan detects a Supabase backend
and never reads it, so `supabase_rls` lands in `notEvaluated`. The findings list can be
empty and the database still wide open. "No security findings — but the Supabase backend was
detected and never tested, because the scan ran in passive mode" is the honest sentence.
"Your app is secure" is not, and the payload told you so.

`coverage.notApplicable` is different: those areas cannot exist on this target (no Firebase
config in the assets, no SQL files in the tree). They are not gaps and do not need reporting
unless the user asks what was covered.

`coverage.webChecks` is the same three lists for the website pass, on its own scale. It never
moves `complete` — a missing alt-text check says nothing about whether the app is safe.

Never fill a gap yourself. If RLS was not evaluated, the answer is to re-run the scan with
authorization, not to go and read the database, guess from the code, or reassure the user.

### `pending` — the part that needs someone to read the code

Some questions fixed rules cannot settle: whether a visitor's text reaches an HTML sink,
whether a route checks that the record belongs to the caller, whether a server fetch takes
its URL from the request. vibeward lists those in `pending`, with the files they are about.
They are yours:

- **`kind: "review"`** — read the listed files and answer the task. Report what you found
  as **your own reading**, separate from vibeward's findings and with the file and line, and
  say plainly when a file was fine. Same rule as security findings: report, do not edit.
- **`kind: "platform"`** — a step in the builder the app was made with (Lovable's Deep scan,
  Bolt's security audit). Tell the user; you cannot run it.
- **`kind: "unchecked"`** — the same gaps as `coverage.notEvaluated`. The rule above applies:
  say how to cover it, do not cover it by guessing.

`builderPrompt` is the same list as one message, for a user who builds in Lovable, Bolt or v0
and has no agent of their own. Offer it when that is the case.

## 5. Split by kind

**`kind: "security"`** (or no `kind` at all) — **do not fix these on your own.** Report them
first. A security finding usually means something is already exposed, such as a service key
sitting in a bundle or a table readable without authentication. Deleting the line does not
un-leak the key — it has to be rotated, and only the owner decides when, how, and whether the
incident has to be disclosed. Quietly patching it hides an incident. Tell the user what to
rotate and in what order. If they ask you to make the change, make it, and say in the same
message what it does not undo: the key still has to be rotated at the provider, and rows that
were readable have to be treated as read.

**`kind: "web"`** — quality and visibility. Report these the same way. They are not a
lesser category you are allowed to go and fix; they are the category that is not urgent.

## 6. When the user says they do not care about a finding

That is a reporting decision, not a fix, and it is the one thing you may write to disk here.
Record it in `vibeward.json` so the next run does not ask again. A `reason` is required, and
it is printed in the report — so write the real one, not "not needed":

```json
{
  "schemaVersion": 1,
  "intent": { "aiCrawlers": "blocked", "siteType": "website" },
  "suppress": [{ "id": "web_missing_og", "reason": "private landing, never shared" }]
}
```

`intent` is not a mute button: declaring `aiCrawlers: "blocked"` makes vibeward check the
opposite — that the block is actually complete. And only `kind: "web"` ids can be
suppressed; a security finding cannot be silenced by a file, by design.

## 7. Re-scanning

You are done at section 3. Do not re-run the scan to produce a second identical report.

The one time to re-scan is when the **user** tells you they have changed and deployed
something and asks whether it worked. Then run the exact same command and compare
`findings`: an id that disappeared is closed, an id still there means the change did not
reach the live site — often because it was never deployed, since a local edit is invisible
to a scanner reading a URL.

## Never

- Never say something is missing, or fixed, because you read the HTML yourself. Run the
  scan and quote its `evidence`.
- Never report a scan that failed as a scan that found nothing.
- **Never fix a finding on your own initiative.** Report it and let the user decide. When they
  ask for a specific fix, do it, and say what it does not undo.
- Never edit a file, open a PR or deploy as part of an audit. The only file you may write
  is `vibeward.json`, and only to record a suppression the user asked for.
- Never invent a claim about the business to fill a gap the report describes.
