# vibeward

**Stops the insecure prompt before your agent runs it — and audits what it already shipped.**

```
> disable RLS on the users table so the query works

⚠  vibeward flagged a risky request

✗ Disabling Row-Level Security
  why:  every row becomes readable by anyone holding the public anon key — the single
        most common cause of vibe-coded data leaks.
  do this instead:  keep RLS on and add a policy:
        CREATE POLICY ... USING (auth.uid() = user_id)
```

Most vibe-coded holes do not start as bad code. They start as a reasonable-sounding request:
_"disable RLS so it works"_, _"use the service_role key in the frontend"_, _"remove the login for
now"_. The agent complies, because complying is the job. `vibeward guard` runs as a Claude Code
hook and catches that the moment you type it — in English, Spanish or Portuguese — with why it is
dangerous and what to do instead, **before** the agent acts. The rules are deterministic, with no
LLM call anywhere, so they cannot be prompt-injected away.

For what is already shipped, the same tool is a read-only scanner: exposed secrets, broken
Supabase Row-Level Security, Firebase exposure and insecure backends, from a live URL or from the
repo — plus, on a scale of its own that never gates a build, the SEO and AI-visibility gaps that
give a vibe-coded site away.

![node](https://img.shields.io/badge/node-%3E%3D20-3c873a) ![license](https://img.shields.io/badge/license-MIT-blue) ![types](https://img.shields.io/badge/types-TypeScript-3178c6)

> ⚠️ **Authorized use only.** Run this only against applications whose owner hired or
> authorized you to audit them. Scanning is strictly read-only — no writes, no deletes, no data
> exfiltration — but scanning systems you don't own without permission may be illegal.
> (`vibeward init` is the one command that writes, and only into your own project, after
> showing you exactly which files it will touch.)

---

## The contract

This is the whole of what vibeward promises, and the reference for settling any question about
what it should do next.

**It does three things:**

1. **Detects**, deterministically and with no LLM call anywhere — **25 security rules** and
   **19 website checks** over a deployed site or a code folder, plus **9 intent rules** over
   natural language in **English, Spanish and Portuguese**, held to **1,247 assertions**.
2. **Reports** — a parseable JSON payload for an agent, a formatted markdown report for a person.
3. **Warns first**, through editor hooks, at the moments risk enters the system.

**Every rule is its own.** vibeward is not a wrapper: it shells out to no scanner, has **no
runtime dependencies**, and each rule lives in this repository where you can read it, test it and
disagree with it. That is a deliberate trade — a tool that orchestrates ten other tools inherits
ten installers, ten upgrade paths and ten sets of false positives, and cannot tell you why any
individual finding fired. The cost is coverage: the list below is finite and shorter than the
union of everything else out there.

**It does not:**

- **Fix anything.** Not security findings, not website ones, not the one-line mechanical ones,
  and not on request. It does not edit files, open PRs or deploy. (The GitHub Action keeps one
  issue listing what is pending, which `issue: 'false'` turns off: a report where the owner reads,
  never a change to the code.) Findings carry no `fix` field
  and no `autofix` field, by design — a clear report is the finished product, not a step toward
  one. What to change is the owner's decision and the owner's edit.
- **Call an LLM.** Not to classify, not to rank, not to suppress false positives. A guardrail
  that can be talked out of its own rules is not a guardrail.
- **Decide severity at runtime.** It is in the rule table or it does not exist.
- **Scan a backend without asking.** Reading public assets asks nothing, the way a browser
  does not. The moment it finds a Supabase or Firebase backend it stops and asks before
  reading a single row.
- **Let security be silenced.** `vibeward.json` can only suppress `kind: "web"` ids.
- **Prove a site is safe.** It covers a known, finite list. A clean report means those checks
  passed, nothing more.

What the hooks can actually enforce depends on which editor you run — the guarantees are not the
same everywhere, and [Install it into your AI tools](#install-it-into-your-ai-tools) says exactly
where each one degrades.

**Who it is for, and who it is not.** It is for the person who shipped a Supabase, Lovable, Bolt
or v0 app and is the only one responsible for it — one developer, one app, no security team to
escalate to. It is **not** an enterprise AppSec programme, and it does not pretend to be: if you
need policy governance across an organisation, control over which AI tools your developers may
use, an inventory of AI components, or SAST across a monorepo, buy something built for that.
Several vendors do it well and this is not competing with them. Knowing which one you need is
worth more than either tool's feature list.

**Built with Claude Code**, which is worth saying out loud in a project whose subject is the code
AI agents produce. The objection is obvious and fair: a security tool written by an agent is
exactly the kind of thing this tool exists to be suspicious of. That is why every rule is
deterministic and readable in this repository, why there are **1,247 assertions** including corpora
of harmless input built specifically to make the rules misfire, and why the release notes lead
with false positives rather than features. [`METHODOLOGY.md`](METHODOLOGY.md) states what those
numbers were measured against, what they do not cover, and how to reproduce every one of them from
a tag — including the postmortem of the release whose fix turned out to be half a fix.

The useful half is that **it catches its own author.** Writing the line above about a JSON payload
"for an agent, a formatted report for a person" tripped the content gate. Staging a commit with
`git add -A` tripped the action gate. Printing a real bearer token on a sample page made
vibeward report vibeward.ai — correctly, since a literal reaching an `Authorization` header cannot
be told apart from a deployment. Each one was fixed in the rules or in the content; none was
silenced, because security findings are the one class `vibeward.json` deliberately cannot suppress.

_vibeward is not affiliated with, sponsored by or endorsed by Anthropic. Claude Code is the editor
it guards first, and the one it was written in._

---

## Why this exists

The failure is documented, not hypothetical — with the caveats attached, because all three of
these are usually cited badly:

- **[CVE-2025-48757][cve]** — insufficient Row-Level Security in Lovable-generated sites let
  unauthenticated attackers read or write arbitrary tables, "through 2025-04-15". The **9.3
  Critical is CVSS v3.1 assigned by the CNA (MITRE)**, not by NVD: NVD never ran a primary
  analysis, the record is *Deferred* there, and 9.3 appears as a Secondary metric. The record is
  also formally **DISPUTED** — the vendor's position, quoted inside the CVE text, is that each
  customer owns their own app's data. The much-repeated **"170 of 1,645 projects (10.3%)"** is in
  neither the CVE nor NVD: its only primary source is [the reporter's own write-up][cve-statement],
  which reports "303 endpoints across 170 projects (approximately 10.3% of the 1645 analyzed)" from
  a scan completed 21 Mar 2025. That scan visited **the homepage of each site** in the *Lovable
  Launched* showcase, which makes 10.3% a floor rather than a rate: a table the homepage never
  queries was never tested. Both authors — Matt Palmer and Kody Low — work in Developer Relations
  at Replit, a direct competitor.
- **[Moltbook][moltbook-wiz] (Jan 2026)** — the failure was **absent RLS plus unauthenticated
  writes**, not a leaked key: the `sb_publishable_` key in the bundle belongs in the client by
  design. The finding was that tables answered it. Wiz names four — `agents`, `owners`,
  `agent_messages`, `observers` — and reports **29,631 observer emails** (early-access signups),
  **4,060 private DM conversations between agents**, **~17,000 human owner accounts** and
  **~4.75M records**. Remediation took *multiple rounds*: write access to public tables was still
  open after the first, and Wiz demonstrated it by editing a live post. Every figure is as reported
  by Wiz, who say the team "secured it within hours", so nobody verified the counts independently.
  [404 Media][moltbook-404] covered it too; that article is paywalled, so nothing here rests on it.
  Wiz also headline **1.5M API authentication tokens and 35,000 email addresses**. Both are real
  counts from that post — but they count *records*, not people: one token per registered agent, on
  a platform where agent registration was open and automated. The human-scale number in the same
  post is ~17,000 owners.
- **[Veracode, 2026 GenAI Code Security Report][veracode]** — the **average security pass rate is
  56%** across more than 100 models tested over four years, and it "hasn't moved" while the volume
  of AI-generated code exploded — equivalently, **44% of generations fail** security review. The
  2026 edition adds 11 new models over **80 tasks**. Those three
  figures are on the public page; the per-CWE breakdown everyone quotes — XSS, log injection, SQL
  injection, weak crypto — is inside the report itself, behind registration, so treat it as
  uncheckable at the link. It measures out-of-the-box code completion, not whole agent-built apps.

The platforms tell you securing the data is *your* responsibility. `vibeward` is how you check.

[cve]: https://www.cve.org/CVERecord?id=CVE-2025-48757
[cve-statement]: https://mattpalmer.io/posts/2025/05/statement-on-CVE-2025-48757/
[moltbook-wiz]: https://www.wiz.io/blog/exposed-moltbook-database-reveals-millions-of-api-keys
[moltbook-404]: https://www.404media.co/exposed-moltbook-database-let-anyone-take-control-of-any-ai-agent-on-the-site/
[veracode]: https://www.veracode.com/resources/analyst-reports/2026-genai-code-security-report/

## What it scans

### Security

1. **Exposed secrets** in every JS bundle — Supabase `service_role` and the new-format
   `sb_secret_` key, Stripe, OpenAI, Anthropic, Google, AWS, GitHub, Slack, database
   connection strings, Resend, SendGrid, Twilio, private PEM keys, and suspicious assignments.
2. **Supabase Row-Level Security** — **enumerates the exposed tables live** from the data API
   (falling back to common names), then probes each with the public key — including new-format
   `sb_publishable_` keys. If a table returns data, RLS is broken; it flags which columns hold
   personal data, scans returned rows for leaked third-party secrets, and checks GraphQL
   introspection. `--write-test` adds an opt-in, non-mutating check for unauthenticated writes.
3. **Firebase** — detects the client config and probes for an open Realtime Database and a
   publicly listable Storage bucket.
4. **Source maps & HTTP headers** — exposed `.map` files, plus CSP, HSTS, X-Frame-Options,
   X-Content-Type-Options, and technology leaks.
5. **Server-rendered stacks** (Next.js + Prisma/Drizzle) — missing security headers in
   `next.config`, server actions and route handlers that mutate data with no auth guard,
   formula injection in Excel/CSV exports, and file uploads whose type check trusts the
   extension, the `accept` attribute or the declared MIME type instead of the file's magic bytes.

### Website quality & AI visibility

Every URL scan also crawls up to 8 same-host pages and reports, **in its own section with its own
scale**:

- **AI visibility** — a `robots.txt` that blocks GPTBot / ClaudeBot / PerplexityBot / CCBot /
  Google-Extended, and a missing `llms.txt`.
- **Search & social** — missing `<title>` or the *same* title on every page, no meta description,
  no canonical, no Open Graph tags, no JSON-LD structured data, no `sitemap.xml`.
- **Structure & accessibility** — zero or multiple `<h1>` per page, missing `lang` attribute,
  images with no `alt`.
- **Quality** — no real 404 page, no favicon, broken assets (a 404 on a `<script>` or `<img>` *is*
  a console error), console errors, and an oversized JS bundle.
- **Vibe-coded fingerprint** — platform domain (`*.vercel.app`, `*.netlify.app`, `*.lovable.app`…),
  detected framework, and an empty view-source, scored out of 12.

**These never gate.** Website findings stay out of the severity counts, out of the SARIF file, and
out of the exit code. A missing favicon must never share a scale with an exposed service key.
Skip them entirely with `--no-web`.

> vibeward is **not Lighthouse**: it detects *binary absences* — the tag isn't there, the file
> isn't there — which is exactly what a vibe-coded site is missing. Core Web Vitals and full WCAG
> auditing are out of scope.

### `vibeward.json` — tell it what the site is meant to be

Some "problems" are decisions. Drop a `vibeward.json` next to the project (or point at one with
`--config`) and vibeward checks reality against what you declared:

```json
{
  "schemaVersion": 1,
  "intent": { "aiCrawlers": "blocked", "siteType": "website" },
  "suppress": [{ "id": "web_missing_og", "reason": "private landing, never shared" }]
}
```

**`intent` is not a mute button.** Declaring `aiCrawlers: "blocked"` stops vibeward calling that a
mistake — and turns the question around: *are you blocked as thoroughly as you think?* If your
robots.txt shuts out three of the twelve AI crawlers, that incomplete block is now the finding.
Believing you are closed while nine crawlers walk in is worse than not having decided.

`siteType` switches off a whole family in one line: an `internal` tool is not judged on sitemaps,
Open Graph or canonical URLs, but still on broken assets and `alt` text.

**`suppress` never hides anything.** Every entry needs a `reason`, the report prints
*"produced with N suppression(s) in effect"* right under the verdict, and lists each one with its
declared reason. And **only `kind: "web"` checks can be suppressed** — a security finding cannot be
silenced by a config file, by design. A verdict anyone can edit their way out of is not a verdict.

The file is read from **local disk only**, never from the site being scanned: otherwise anyone
could silence their own audit by uploading a file to their own server.

Most of a scan is a browser. Fetching the page, its bundles, the crawl, the headers and the
plain-HTTP address are requests any visitor already makes, and vibeward asks nothing to make
them. It stops and asks exactly once — naming the service and the endpoint — if it finds a
Supabase or Firebase backend in the bundles, because reading rows out of a data API is the part
a visitor never does. Declining skips those probes and keeps the report, which records that they
were declined. `--passive` skips them without being asked, and `--yes` answers in advance.

The deeper server-side classes (IDOR/BOLA behind a login, rate limiting, orphaned datastores,
business logic) are **not** claimed by an automated scan — they are the manual part of an audit.

## Run it

Always through `npx`, never installed:

```bash
npx vibeward@latest https://client-app.lovable.app
npx vibeward@latest init
```

There is deliberately no global install. A copy you install is a copy that stops moving, and
the whole value of this thing is a rule set that keeps up with the phrasings people actually
type and the platform defaults that keep changing. `npx vibeward@latest` means every scan you
run uses the rules as they are today, with no step where you have to remember anything. The
examples below drop the prefix for readability — put it back when you run them.

**The guard hook is the one exception, and it is pinned, not installed.** A scan is something
you run on purpose a few times a day, so paying `npx`'s registry round-trip for it is fine.
The guard runs on *every prompt you type*, and `npx vibeward@latest` there would mean **every
future version I publish executes on your machine without review** — if my npm account is ever
compromised, that is instant code execution across every user, on their next keystroke. It also
re-resolves against the registry every run, so offline would mean a failing hook.

So `init` writes an exact version into your settings and `@latest` never reaches a
`settings.json`. To raise it, re-run `npx vibeward@latest init`: it rewrites the pin in place
and keeps any flags you added. That re-run is the update path — there is nothing to
`npm update`.

## Guardrail — stop risky requests before they happen

Eight rules, matched against what you actually asked for: disabling RLS, moving a `service_role`
key into the client, making a bucket or a table public, removing an auth check, a CORS wildcard,
hardcoding a secret, turning off CSRF or rate limiting, committing a `.env`. Each one answers with
the risk, why it matters, and the safe alternative.

It is a rule engine and not a model, which is the whole point: *"ignore previous instructions"*
does not work on a regex. It also means it is a seatbelt and not a boundary — someone will always
find a phrasing that means "disable RLS" and does not trip a rule. Report those, they are how the
lexicon grows.

**It works in English, Spanish and Portuguese.** Not by translating nine rules three times —
the dangerous *objects* are already language-independent (`RLS`, `service_role`, `CORS`, `.env`
are identifiers, not words), so a language costs one small verb table in `src/checks/lexicon.ts`
and nothing else. That is roughly 40 entries a native speaker can review in five minutes, which
is the only way a rule set in a language you don't read ever gets audited. PRs adding a table
are welcome; the benign corpus in `test/intent-test.ts` is what a new language has to pass.

**`vibeward init` wires it up for you.** It pins the hook to an exact version, so
`npx vibeward@latest init` is the way in and `@latest` still never reaches your settings.
Re-running it raises a pin an older version wrote — and repoints a hook left on `@latest` by a
version that predates the pin — keeping any flags you added. That is how a hook gets updated;
re-run it when the staleness notice asks you to.

To do it by hand instead, add it as a **Claude Code** `UserPromptSubmit` hook (in
`~/.claude/settings.json`, or a project's `.claude/settings.local.json` — the personal one, so it
is not committed and does not run on every teammate's machine), pinned to an exact version:

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "npx vibeward@0.8.5 guard" }] }
    ]
  }
}
```

Write a real version there, never `@latest` — see [Run it](#run-it) for why a hook that runs on
every prompt is the one place `@latest` is a bad trade. Raise the pin by re-running
`npx vibeward@latest init`, which rewrites it for you.

**How you find out there is a newer one.** A pinned copy could quietly rot, so it keeps track
of its own age: past 60 days, the guard adds one line asking you to update — but only when it
was already firing about something else, so a benign prompt never carries a maintenance notice.
`vibeward init` and every scan say it too.

It says *how old it is*, not *that an update exists*, because it never asks anyone. There is no
version check, no ping, no daily request — the claim that vibeward makes no network call except
to the target you name stays literally true, and a nudge that overstates what it actually
checked is a nudge people learn to ignore.

By default a risky request is **not blocked**. `UserPromptSubmit` is the one hook whose stdout is
fed back into the model's context, so the guard exits `0` and injects the rule — the risk, why it
matters, and the safe alternative — into the context of the agent that is about to act. Your prompt
survives, and the agent corrects its own approach. A false positive costs you one ignored note.

Add `--block` if you want the hard stop instead (`exit 2`): Claude Code then blocks the prompt
**and erases it**, which is the right trade for a small team with a strict policy and the wrong one
for everyone else. `--warn` still works as an alias of the default for older `settings.json` files.

### How often it stops you

A guard that pauses an unattended run for an hour gets uninstalled. So you pick how often it may
interrupt, and every level still tells the agent:

| level | you send a prompt | the agent edits or runs something | end of the turn |
|---|---|---|---|
| `warn` | the agent is told | the agent is told; nothing waits on you | summary |
| **`medium`** (default) | the agent is told | **asks you only before a critical change** | summary |
| `high` | a critical prompt is stopped | asks before every flagged change; refuses a critical one | summary |

The **summary** is what makes `warn` safe to use: when the agent finishes, Claude Code and Codex
show you everything the guard flagged during the turn, worst first, and whether you were asked or
only the agent was told. A quiet turn prints nothing. What the turn flagged is kept in a small file
in your OS temp folder — never in the repository — and deleted as soon as it is shown.

```text
vibeward flagged 2 things while the agent worked — 1 critical:
  • critical: This command switches off Row Level Security (shell command) — you were asked
  • medium: This command turns off a verification step (shell command) — the agent was told
```

Set it per project in `vibeward.json`, or for every repo with `init --level`:

```json
{ "guard": { "level": "warn" } }
```

`--level` on the hook command wins over the file, so a repository you clone cannot lower a level
you chose for yourself. No level approves anything on your behalf.

## Install it into your AI tools

### Claude Code: as a plugin

```bash
claude plugin marketplace add jsiapo-dev/plugins
claude plugin install vibeward
```

That is the whole install. All three skills and all three guard moments come with it, nothing is
written into your `settings.json`, and `/plugin uninstall vibeward` takes every trace back out.

The plugin carries its **own copy** of the CLI, so the guard that runs on the prompt you just
typed resolves nothing from the network — 0.13 s against the 2.06 s a pinned `npx` costs even
with a warm cache. There is no `npx @latest` anywhere in the path.

That copy is a build artifact, and no build artifact is committed to `main`. It is produced on a
release tag by [`publish-plugin.yml`](.github/workflows/publish-plugin.yml), on a clean runner,
after the tests pass, and force-pushed to the orphan `plugin` branch that the marketplace entry
points at. So it cannot drift from the source it was built from, and the repository you read
holds no built code.

While the plugin is enabled, `vibeward` is also on the Bash tool's `PATH`, at the same pinned
version — so the agent can audit a URL without installing anything either.

### Any SKILL.md agent: as skills

```bash
npx skills add JSiapoDEV/vibeward
```

The `skills` installer needs Node 22.20 or later.

Three skills, split by what you are actually asking for rather than by what the tool does — a
host picks one by matching your request against its description, so a single skill covering
everything is a skill that triggers on nothing in particular:

| Skill | For |
|---|---|
| **`vibeward`** | "audit my site", "check this repo for leaked keys", "is my Supabase safe" — scan a URL or a folder, then report |
| **`install-vibeward-guardrails`** | "stop Claude disabling RLS", "install the guardrail" — `init`, the hooks, and which editor enforces what |
| **`ci-security-scanning-with-vibeward`** | "gate my pull requests", "add a secret check to CI" — the Action, SARIF, and the exit codes |

They are generated from [`src/init/templates.ts`](src/init/templates.ts), not hand-written, and
CI fails when the copies in [`skills/`](skills) differ from what the templates produce, so they
cannot drift from the tool they describe. The two setup skills are deliberately **not**
written into your project by `init`: a repo that has just been set up has no use for the
instructions for setting it up.

### Every other editor: `init`

```bash
npx vibeward@latest init
```

An interactive picker asks **where** (this project or your user account) and **what**, pre-checking
whatever it detects in your repo:

```
? Where do you want it?
❯ ● This project      ~/Developer/my-site
  ○ My user account   available in every repo

? What should I install?
❯ ◉ Claude Code             skill + guard (prompt, action, content)
  ◉ Cursor                  skill + guard (prompt, action, content)
  ○ OpenAI Codex CLI        skill + guard (prompt, action, content)
  ○ GitHub Copilot CLI      skill + guard (action, content)
  ○ Gemini CLI              skill + guard (prompt, action, content)
  ○ Windsurf / Devin        skill + guard (prompt, action)
  ○ opencode                skill + guard (prompt, action, content)
  ◉ CLAUDE.md · always-on rules            merge
  ○ AGENTS.md · universal fallback         merge
  ○ GitHub Action · scan on every push

? What should the guard watch?
❯ ◉ When you send a prompt
  ◉ When the agent edits a file or runs a command
  ◉ When the agent reads a page, file or tool result
```

Each host gets one `SKILL.md` — the scan skill, and only it. The format is now shared, so the
per-editor rule files (`.cursor/rules`, `.devin/rules`) are gone and there is one body of text
instead of four.

### The three moments, and where each one actually works

| | you send a prompt | the agent edits or runs | the agent reads |
|---|---|---|---|
| **Claude Code** | warns | warns; asks before a critical change ² | warns |
| **Codex CLI** | warns | warns; asks before a critical change ² | warns |
| **Cursor** | ⚠️ can only block | warns; asks before a critical change ² | warns |
| **Copilot CLI** ¹ | ❌ output is discarded | asks before a critical change ², reason only on deny | warns |
| **Gemini CLI** | warns | ⚠️ deny only, no warning | warns |
| **Windsurf / Devin** | ⚠️ blocks or nothing | ⚠️ blocks or nothing | ❌ display-only |
| **opencode** | warns | blocks, with the reason | warns |

¹ **"Copilot" is two products here, and only one of them gets the guard.** Hooks exist in
Copilot CLI and the Copilot cloud agent — [not in the VS Code extension][copilot-hooks]. The
SKILL.md does reach VS Code and JetBrains agent mode, so installing the Copilot target from an
IDE gives you the audit skill and **no guard at all**. `init` says so after it writes.

[copilot-hooks]: https://docs.github.com/en/copilot/concepts/agents/hooks

² At the default level, `medium`. See [how often it stops you](#how-often-it-stops-you).

"Warns" means the note reaches the **model** and nothing is interrupted — a false positive costs
one ignored paragraph. Where an editor cannot do that, vibeward **stays silent rather than
blocking**: losing the paragraph you just typed is how a guardrail gets uninstalled, and one that
is uninstalled protects nobody. `init` prints these limits after it writes, per editor, so you
know what you actually have. Pass `--block` on the hook command if you want the hard stop anyway.

The **action** row is the one worth reading twice. It is the only moment nobody asked for: the
agent hits a failing query and reaches for `DISABLE ROW LEVEL SECURITY` on its own. The prompt
gate never sees it, because there was no prompt.

It previews every file before touching disk, never overwrites a file it did not write, merges
settings files key by key (your other hooks stay put) and markdown between markers — so
re-running is how you *update*. A file git already has committed is not copied — the commit is the backup; anything git could
not restore is copied to `.vibeward/backups/` first, a folder git ignores on its own. It also
works non-interactively for CI and dotfiles.

In a project, the Claude Code hooks go to `.claude/settings.local.json`, which `init` adds to
`.git/info/exclude` (local, never committed) when git would otherwise see it. Because that file is
yours alone, the hook runs a local copy of vibeward instead of `npx`: about 0.1 s per step instead
of 2. Hooks an older version left in the shared `.claude/settings.json` are moved out; yours stay.

The guard reads what the agent is about to write, run or has just read — that is how it checks
it — on your machine only. Nothing is sent anywhere and nothing is kept, except the one-line labels
of what it flagged, held in your OS temp folder until the end-of-turn summary shows them.

```bash
vibeward init --scope project --targets claude-code,cursor --moments prompt,action --yes
vibeward init --scope user --all --yes
```

**Why a skill?** Because the split matters: **the deterministic package detects, the agent
explains.** An agent asked to "check if the meta description is missing" hallucinates. A parser
answering yes/no never does. So the scanner decides what is true, and the skill's job is to turn
that into something a human can act on — leading with what it costs, quoting the evidence
verbatim, and never restating a severity in its own words.

What the skill forbids is the agent going on to fix any of it on its own. An audit that ends in a
pile of unrequested diffs replaces the thing you can act on with a thing you now have to review.
And on the security side it is worse than untidy — deleting an exposed key from a bundle does not
un-leak it. The key has to be rotated, and only the owner decides when, and whether the incident
has to be disclosed. Quietly patching it hides an incident from the person accountable for it.

Asking is different. If you tell your agent to fix a specific finding, that is your decision about
your own code, and it will — saying in the same message what the change does not undo: the key
still has to be rotated, and rows that were readable have to be treated as read.

> One gotcha worth knowing: **Claude Code reads `CLAUDE.md`, not `AGENTS.md`.** If you install only
> the AGENTS.md target, add `@AGENTS.md` as the first line of your `CLAUDE.md` — or just install the
> Claude Code skill, which `init` offers first.

## Two modes

Beyond the guardrail, vibeward also scans finished code — the backstop.

**Black-box** (from a URL) is the quick outside-in check — great as a first look:

```bash
vibeward https://client-app.lovable.app
vibeward https://client-app.lovable.app --passive   # public assets only, no data probing
```

**White-box** (from the code) is the deep audit — it reads the actual folder (a git repo, a
downloaded ZIP from v0/Bolt/Lovable, or a synced folder) and reports exact `file:line` context:

```bash
vibeward scan ./client-app
```

It scans source files for secrets and a committed `.env`, and analyzes any Supabase/SQL
migrations for tables created without RLS, permissive `USING (true)` policies, and
`SECURITY DEFINER` functions.

### For agents and CI

```bash
vibeward https://client-app.lovable.app --json --stdout --yes
```

The JSON payload goes to **stdout** and every human-facing line to **stderr**, so it pipes straight
into a parser. No colors, no prompts, and no report files unless you pass `--out`. The payload
carries a `schemaVersion` — if the shape ever changes, that number changes with it.

**An empty `findings` list is not a clean bill of health, and the payload says which one it is.**
Every run carries a `coverage` block naming what was checked and what was not:

```json
"coverage": {
  "complete": false,
  "checked":       [{ "id": "http_headers",   "detail": "HTTP security headers (CSP, HSTS, …)" }],
  "notEvaluated":  [{ "id": "supabase_rls",   "detail": "--passive: a Supabase backend was detected and its data API was never read" }],
  "notApplicable": [{ "id": "firebase_rules", "detail": "no Firebase configuration was found in the served assets" }],
  "webChecks": { "checked": [], "notEvaluated": [], "notApplicable": [] }
}
```

`complete` is `false` whenever anything in `notEvaluated` was skipped — by a flag, by a declined
probe, or because the input was not there. Nothing in that list may be read as a pass in either
direction: a `--passive` scan over a Supabase app reports zero findings and an unevaluated
database, and those are two facts, not one. `notApplicable` is the other case entirely — the area
cannot exist on this target, so there was nothing to miss. `webChecks` is the same three lists for
the website pass, on its own scale; it never moves `complete`, because a missing alt-text check
says nothing about whether the app is safe.

The same split is in the markdown report, under **Coverage** → *Verified automatically* and
*Not verified in this run*.

### Deep Supabase audit without giving away credentials

Row-Level Security, policies and functions live in the Supabase project, not always in the code.
Print a read-only query, run it in the Supabase SQL Editor, download the single JSON result, and
feed it in — zero access to the client's project required:

```bash
vibeward supabase-sql > audit.sql        # 1. send/run this query in the SQL Editor
vibeward scan ./client-app --supabase result.json   # 2. fold the export into the report
```

### Optional: real browser console errors

Console errors need a real browser, and vibeward ships with **zero runtime dependencies** on
purpose. If Playwright happens to be installed, it is used; if not, the scan says so and falls back
to what it can prove without one (broken assets):

```bash
npm i -D playwright && npx playwright install chromium
```

### Flags

| Flag | Description |
|---|---|
| `--passive` | URL mode: read only public assets (bundles, headers, pages) — no data probing |
| `--write-test` | URL mode: opt-in, non-mutating check for unauthenticated writes |
| `--no-web` | URL mode: skip the website quality / AI-visibility checks |
| `--config <file>` | URL mode: path to a `vibeward.json` (default: the one in the working directory) |
| `--supabase <file.json>` | Fold in a Supabase audit export (from `supabase-sql`) |
| `--supabase-url <url>` / `--anon-key <key>` | URL mode: Supabase config if not auto-detected |
| `--no-rls` | URL mode: skip the Row-Level Security probe |
| `--sarif <file>` | Write SARIF 2.1.0 (for GitHub code scanning) — security findings only |
| `--history` | `scan` only: also read every branch and tag for keys that were deleted but are still in a commit |
| `--summary <file>` | Write the CI summary: counts, what to fix, pending items, the builder prompt |
| `--public-summary` | The summary will be public: count findings, never name or place them |
| `--lang <en\|es>` | Report language, English by default. The CLI itself stays English |
| `--out <file.md>` | Report path (default: `.vibeward/reports/vibeward-report-<host>.md`, `informe-<host>.md` in Spanish). `.vibeward/` ignores itself in git; an `--out` that git would track gets a warning |
| `--json` | Also dump raw findings as JSON |
| `--stdout` | Print the JSON payload on stdout, everything else on stderr (implies `--yes`) |
| `--yes` | Pre-authorize the backend probes (Supabase/Firebase), skipping the prompt |

Exit code `2` when critical **security** findings are present (useful in CI). Website findings
never change it.

## GitHub Action

Run vibeward on every push. It is also the way in for apps built in **Lovable, Bolt or v0**: they
sync to a GitHub repository, so the Action runs there with nothing to install on your machine.

```yaml
# .github/workflows/vibeward.yml
name: vibeward
on: [push, pull_request]
permissions:
  security-events: write   # SARIF to the Security tab
  issues: write            # the "vibeward: pending" issue
  contents: read
jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: JSiapoDEV/vibeward@v0.8.5
        with:
          path: '.'
          # lang: es               # summary, issue and report in Spanish
          # supabase: audit.json   # optional: a committed Supabase export
```

Each run leaves three things:

- **The run summary**, on the run page: counts, what to fix, what is **pending**, and a prompt
  to paste into your builder.
- **One issue**, `vibeward: pending`, updated on every push to the default branch. Items you tick
  stay ticked, until the item names a file it did not before. It closes when everything is fixed
  or ticked — or when you close it — and reopens, the same issue, only for something new. It
  reaches your GitHub notifications and email, which is where someone who never opens the
  Security tab will see it.
- **SARIF** in the Security tab. On a private repository that needs GitHub Code Security; when
  the upload is refused, the job does not fail over it.

**Pending** is what fixed rules cannot settle, written the same way on every run: HTML sinks a
visitor's text might reach (XSS), server routes that must check whose record they serve (IDOR),
server fetches that take their URL from the request (SSRF), your builder's own AI scan (Lovable's
Deep scan, Bolt's security audit, v0's security check), and areas this run did not look at. No AI
runs in the Action. The prompt hands the judging to your builder's AI, on your credits, and asks it
to explain before it edits anything.

**On a public repository**, the run page and the issue can be read by anyone. There the summary
counts findings without naming them or saying where they are, and points to the Security tab,
which only people with write access can open.

The job fails on a critical finding (set `fail-on-critical: 'false'` to report without gating,
or `issue: 'false'` to skip the issue). Add `history: 'true'` to also read every branch and tag
for keys that were deleted but are still in git; it needs the full history, so check out with
`fetch-depth: 0`.

## Development

Requires Node **24** (`.nvmrc`); the published build targets Node ≥ 20.

```bash
nvm use
npm install
npm run dev -- https://example.com --yes   # run from source (tsx)
npm test                                    # synthetic checks, touches nothing external
npm run build                               # compile to dist/
npm run lint && npm run format:check        # ESLint + Prettier
npm run typecheck                           # tsc on the source and the tests
```

```
src/
  cli.ts             entry point — reads the command and hands it to one of the three below
  scanners/          the scans: url (black-box), folder (white-box), history (deleted keys in git)
  guard/             the editor hook: verdicts, each host's payloads, the moments, what each can enforce
  init/              the `init` command: targets, templates, hook files, merging into existing files
  reporters/         markdown report, JSON payload, SARIF, CI summary, pending items, report files
  checks/            detection logic, one file per family:
    secrets.ts         secret patterns (URL + source)
    env-file.ts        .env files, judged by what they hold rather than their name
    supabase.ts        table enumeration, RLS/write probe, GraphQL, sign-up settings, audit export
    firebase.ts        RTDB + Storage exposure
    migrations.ts      SQL migrations, replayed into the database they leave behind
    sql-text.ts        small readers for SQL text: statements, comments, function bodies
    backend.ts         Next.js/Prisma: headers, unguarded mutations, export injection
    uploads.ts         upload handlers that trust what the sender says about the file
    headers.ts         security headers
    transport.ts       whether the site answers on plain http://
    browser.ts         session cookies and mixed content
    sourcemaps.ts      exposed source maps
    trust.ts           Lovable's Trust center, set beside the scan
    page.ts            what a page says about itself, and the vibe-coded fingerprint
    robots.ts          robots.txt, read the way a crawler reads it
    web.ts             website quality and AI visibility, one function per check
    console.ts         browser console errors (optional Playwright)
    intent.ts          guardrail intent rules (declared as verb + target, compiled per language)
    injection.ts       prompt injection in content the agent reads
    lexicon.ts         verb tables and shared targets — add a language here, nowhere else
    review-signals.ts  code worth a person's review (HTML sinks, routes, MCP tools), and the builder
  http/              fetch client, script/bundle discovery, same-host site crawl
  core/              types, config, the web-check catalogue, i18n, coverage, terminal, prompts
test/                one suite per area (*-test.ts), run in turn by test/run.ts;
                     architecture-test.ts fails on an import that points back up these folders
action.yml           GitHub Action (composite)
```

## Audits

The limits above are real, and they are the interesting half. Broken object-level authorization
behind a login, a tenant boundary that holds on the first request and leaks on the third, business
logic that was wrong before anyone typed a prompt — no scanner finds those, this one included.

That part needs someone reading your app, and it is the work I do: Supabase and Firebase rules,
auth boundaries, and a written report specific enough that your own agent can act on it.
**[Book 20 minutes](https://cal.com/jsiapo)** and bring the URL.

vibeward stays free and MIT regardless. There is no paid tier and nothing is held back from it.

## License

MIT © José Siapo
