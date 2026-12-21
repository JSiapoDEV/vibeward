// The report, the JSON payload and the SARIF file: what they say and how.
// Synthetic data only: no real secrets, and nothing external is touched.

import { checkHeaders } from '../src/checks/headers.js';
import { buildReport } from '../src/reporters/markdown.js';
import { analyzeMigrations } from '../src/checks/migrations.js';
import { toSarif } from '../src/reporters/sarif.js';
import { checkWeb } from '../src/checks/web.js';
import { fingerprintStack, parsePage } from '../src/checks/page.js';
import { scanFolder } from '../src/scanners/folder.js';
import { buildPending, builderPrompt, pendingMarkdown } from '../src/reporters/pending.js';
import {
  builderFromFile,
  builderFromHost,
  collectSignals,
  emptySignals,
} from '../src/checks/review-signals.js';
import { ciSummary } from '../src/reporters/ci.js';
import { groupRepeated } from '../src/core/group.js';
import { coverage, localize, localizeFingerprint } from '../src/core/i18n.js';
import type { CoverageEntry } from '../src/core/coverage.js';
import type { Finding } from '../src/core/types.js';
import { notApplicableChecks } from '../src/core/config.js';
import { VERSION } from '../src/core/version.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, done } from './harness.js';
import { covered, goodFiles, emptyFiles } from './fixtures.js';

console.log('\n1. Report generation');
{
  const { markdown, counts } = buildReport({
    target: 'https://demo.lovable.app',
    dateISO: '2026-08-09',
    findings: [
      {
        id: 'a',
        label: 'service_role exposed',
        severity: 'critical',
        check: 6,
        cwe: 'CWE-863',
        evidence: 'JWT role=service_role',
        exploit: 'anyone extracts it from the bundle',
        impact: 'total database access',
        why: 'bypasses all RLS',
        references: ['https://cwe.mitre.org/data/definitions/863.html'],
      },
      {
        id: 'b',
        label: 'Missing CSP',
        severity: 'medium',
        check: 22,
        evidence: 'Absent',
        why: 'defense against XSS',
      },
    ],
    rls: {
      projectUrl: 'https://x.supabase.co',
      probed: 60,
      enumerated: 0,
      exposedCount: 1,
      exposed: [
        {
          table: 'users',
          status: 'exposed',
          readable: true,
          rowsTotal: 1200,
          columns: 8,
          leakedColumns: ['email', 'phone'],
        },
      ],
      piiTables: [{ table: 'users', status: 'exposed', leakedColumns: ['email', 'phone'] }],
      writable: [],
      dataSecrets: [],
      allResults: [],
    },
    scanned: [
      covered('Headers', 'Cabeceras'),
      covered('Secrets', 'Secretos'),
      covered('RLS', 'RLS'),
    ],
    lang: 'en',
  });
  assert(counts.critical === 1, 'counts 1 critical');
  assert(markdown.includes('Executive summary'), 'report has executive summary');
  assert(markdown.includes('users'), 'report lists exposed table');
  assert(markdown.includes('email, phone'), 'report flags PII columns');
  assert(markdown.includes('NOT PRODUCTION-READY'), 'verdict reflects critical');
  assert(markdown.includes('Classification:'), 'report renders CWE classification');
  assert(markdown.includes('Risk:'), 'report renders the risk');
  assert(markdown.includes('References:'), 'report renders references');
}

console.log('\n2. SARIF output');
{
  const sarif = JSON.parse(
    toSarif(
      [
        {
          id: 'stripe_secret',
          label: 'Stripe key',
          severity: 'critical',
          check: 2,
          source: 'src/a.ts:5',
          why: 'bad',
        },
        {
          id: 'missing_header_csp',
          label: 'No CSP',
          severity: 'medium',
          check: 22,
          source: 'https://x.com',
          why: 'meh',
        },
      ],
      '0.1.0',
    ),
  ) as { version: string; runs: { results: unknown[] }[] };
  assert(sarif.version === '2.1.0', 'SARIF version 2.1.0');
  assert(sarif.runs[0]!.results.length === 2, 'SARIF has one result per finding');
}

console.log('\n3. Report language — the same document in Spanish');
{
  const findings: Finding[] = [
    ...checkHeaders(new Headers()),
    ...checkWeb({
      pages: [parsePage('<html><body><h1>a</h1><h1>b</h1></body></html>', 'https://x.test/')],
      files: goodFiles(),
      brokenAssets: [],
      jsBytes: 0,
      consoleErrors: null,
    }),
  ];

  const es = buildReport({
    target: 'https://x.test',
    dateISO: '2026-08-16',
    findings: findings.map((f) => localize(f, 'es')),
    rls: null,
    scanned: [covered('Headers', 'Cabeceras')],
    lang: 'es',
  }).markdown;

  assert(es.includes('# Informe de auditoría'), 'the title is Spanish');
  assert(es.includes('Resumen ejecutivo') && es.includes('Qué hacer'), 'so is the scaffolding');
  assert(es.includes('Cabeceras'), 'the coverage list uses its Spanish sentence');
  assert(es.includes('Falta la cabecera Content-Security-Policy'), 'and so are the findings');
  assert(!es.includes('What to do'), 'no English field labels leak into a Spanish report');

  const en = buildReport({
    target: 'https://x.test',
    dateISO: '2026-08-16',
    findings,
    rls: null,
    scanned: [covered('Headers', 'Cabeceras')],
    lang: 'en',
  }).markdown;
  assert(en.includes('What to do') && !en.includes('Qué hacer'), 'English stays English');

  // Everything that reaches the page, not just the findings: the fingerprint signal list and
  // the reason a check was skipped are prose a reader sees, and each was English at first.
  const fp = fingerprintStack('<html><body>hi</body></html>', 'https://x.test/', 0, emptyFiles);
  const withFp = buildReport({
    target: 'https://x.test',
    dateISO: '2026-08-16',
    findings: [],
    rls: null,
    scanned: [covered('Headers', 'Cabeceras')],
    lang: 'es',
    fingerprint: localizeFingerprint(fp, 'es'),
    notApplicable: notApplicableChecks({ schemaVersion: 1 }),
  }).markdown;
  assert(withFp.includes('Sin sitemap.xml'), 'the fingerprint signals are Spanish too');
  assert(!withFp.includes('No structured data'), 'and the English ones are gone, not appended');
  assert(
    withFp.includes('no se declaró intención de bloquear'),
    'so is the reason a check did not apply',
  );
  assert(
    !('signalsEs' in localizeFingerprint(fp, 'es')),
    'localizeFingerprint drops the language it did not pick',
  );
  assert(
    localizeFingerprint(fp, 'en').signals.includes('No sitemap.xml'),
    'and English is still the identity case',
  );

  // The overlay is a translation, not a second payload: it must not survive into any output.
  const one = localize(findings[0]!, 'es');
  assert(!('es' in one), 'localize strips the overlay it applied');
  assert('es' in findings[0]!, 'and does not mutate the finding it was given');
  assert(localize(findings[0]!, 'en').label === findings[0]!.label, 'English is the identity case');
}

console.log('\n4. The report claims nothing about who authorized the scan');
{
  const md = buildReport({
    target: 'https://x.test',
    dateISO: '2026-08-16',
    findings: [],
    rls: null,
    scanned: [covered('test', 'prueba')],
    lang: 'en',
  }).markdown;
  // vibeward cannot know the operator's relationship to the site — only that somebody typed
  // a URL. A deliverable that certifies permission on their behalf is a liability the moment
  // it is forwarded, and it was never true of a `--yes` run in the first place.
  assert(!/owner's authorization/i.test(md), 'no claim of the owner having authorized it');
  assert(
    !/(owner'?s? |by the |with the |had )authoriz/i.test(md) && !/authorized (by|to)\b/i.test(md),
    'and no sentence anywhere asserting that permission was given',
  );
  assert(md.includes('non-destructive'), 'it describes what it did instead');

  const passive = buildReport({
    target: 'https://x.test',
    dateISO: '2026-08-16',
    findings: [],
    rls: null,
    scanned: [covered('test', 'prueba')],
    lang: 'en',
    active: false,
  }).markdown;
  assert(passive.includes('read-only'), 'a passive scan is described as read-only');
  assert(
    !buildReport({
      target: 'https://x.test',
      dateISO: '2026-08-16',
      findings: [],
      rls: null,
      scanned: [covered('test', 'prueba')],
      lang: 'en',
      active: true,
    }).markdown.includes('read-only'),
    'an active scan does not call itself read-only, because it probed',
  );
}

console.log('\n5. Pending — what vibeward hands on, the same way every run');
{
  // Which builder made the repository, from what each one leaves behind.
  assert(
    builderFromFile('package.json', '{"devDependencies":{"lovable-tagger":"^1"}}') === 'lovable',
    'lovable-tagger in package.json: Lovable',
  );
  assert(builderFromFile('.bolt/prompt', null) === 'bolt', '.bolt/: Bolt');
  assert(builderFromFile('.replit', null) === 'replit', '.replit: Replit');
  assert(
    builderFromFile('package.json', '{"name": "my-v0-project"}') === 'v0',
    "v0's default package name: v0",
  );
  assert(
    builderFromFile('package.json', '{"name": "shop", "dependencies": {"next": "15"}}') === null,
    'a plain Next.js app is not guessed to be v0',
  );
  assert(
    builderFromFile('apps/web/package.json', '{"devDependencies":{"lovable-tagger":"1"}}') === null,
    'only the root package.json names the builder',
  );
  assert(builderFromHost('my-app.lovable.app') === 'lovable', 'host *.lovable.app: Lovable');
  assert(
    builderFromHost('my-app.vercel.app') === null,
    'vercel.app is everyone, never v0 by guess',
  );

  // HTML sinks.
  const sinks = emptySignals();
  collectSignals(sinks, 'src/Post.tsx', '<div dangerouslySetInnerHTML={{ __html: body }} />');
  collectSignals(sinks, 'src/Note.vue', '<div v-html="note.body"></div>');
  collectSignals(sinks, 'src/Card.svelte', '<p>{@html card.text}</p>');
  collectSignals(sinks, 'src/dom.ts', 'el.innerHTML = value;');
  collectSignals(sinks, 'src/check.ts', 'if (el.innerHTML === "") return;');
  collectSignals(sinks, 'src/Post.test.tsx', '<div dangerouslySetInnerHTML={{ __html: x }} />');
  collectSignals(sinks, 'src/Safe.tsx', '<p>{post.body}</p>');
  assert(sinks.htmlSinks.size === 4, 'React, Vue, Svelte and DOM sinks are collected');
  assert(!sinks.htmlSinks.has('src/check.ts'), 'not a sink: comparing innerHTML');
  assert(!sinks.htmlSinks.has('src/Post.test.tsx'), 'not app code: a test file');
  assert(!sinks.htmlSinks.has('src/Safe.tsx'), 'not a sink: text rendered by React escapes itself');

  // Server entry points and fetches built from the request.
  const server = emptySignals();
  const proxy =
    'Deno.serve(async (req) => { const { url } = await req.json(); return fetch(url); });';
  collectSignals(server, 'supabase/functions/proxy/index.ts', proxy);
  collectSignals(
    server,
    'app/api/notes/route.ts',
    'export async function GET(r: Request) { return Response.json({}) }',
  );
  collectSignals(server, 'src/actions.ts', "'use server';\nexport async function save() {}");
  collectSignals(
    server,
    'app/api/rates/route.ts',
    'const q = req.json(); await fetch("https://api.rates.test/v1")',
  );
  collectSignals(
    server,
    'src/components/Search.tsx',
    'const r = await fetch(url, { body: req.body });',
  );
  assert(
    server.serverEntry.size === 4,
    'Edge Functions, route handlers and server actions are entry points',
  );
  assert(
    !server.serverEntry.has('src/components/Search.tsx'),
    'a component is not a server entry point',
  );
  assert(
    server.dynamicFetch.has('supabase/functions/proxy/index.ts'),
    'SSRF lead: fetches what the request sent',
  );
  assert(!server.dynamicFetch.has('app/api/rates/route.ts'), 'not SSRF: a fixed https:// address');

  // The list.
  const gap: CoverageEntry = {
    id: 'supabase_rls',
    status: 'not_evaluated',
    detail: coverage('the live database was not probed', 'no se sondeó la base de datos en vivo'),
  };
  const signals = { ...server, htmlSinks: sinks.htmlSinks, builder: 'lovable' as const };
  const items = buildPending({ scanned: [gap], signals });
  assert(
    items.map((i) => i.kind).join(',') === 'review,review,review,platform,unchecked',
    'reviews first, then the builder, then what was not checked',
  );
  assert(
    items.find((i) => i.id === 'platform_lovable')?.task.en.includes('Deep scan') === true,
    'Lovable is sent to its Deep scan',
  );
  assert(
    buildPending({ scanned: [gap], ignoreUnchecked: ['supabase_rls'] }).length === 0,
    'a gap that is not worth a task here is left to the coverage section',
  );
  assert(
    /and \d+ more|^((?!more).)*$/s.test(pendingMarkdown([], items, 'en')),
    'a long file list is cut in the report, never in the payload',
  );
  assert(
    buildPending({ scanned: [gap], signals })[0]!.files.join() === items[0]!.files.join(),
    'the same scan gives the same list',
  );

  // The prompt.
  const critical: Finding = {
    id: 'rls_turned_off_notes',
    label: 'RLS is switched off on `notes`',
    severity: 'critical',
    check: 6,
    source: 'supabase/migrations/001.sql:2',
    evidence: 'SECRET-EVIDENCE',
    why: '',
    exploit: '',
  };
  const web: Finding = {
    ...critical,
    id: 'web_missing_og',
    label: 'No Open Graph',
    kind: 'web',
    severity: 'medium',
  };
  const prompt = builderPrompt([critical, web], items, 'en') ?? '';
  assert(
    prompt.includes('Do not change anything yet'),
    'the prompt asks for an explanation before any edit',
  );
  assert(
    prompt.includes('RLS is switched off') && !prompt.includes('Open Graph'),
    'it names security findings, not website ones',
  );
  assert(
    prompt.includes('supabase/functions/proxy/index.ts'),
    'and the files each review is about',
  );
  assert(builderPrompt([], [], 'en') === null, 'nothing to say, no prompt');
  assert(
    builderPrompt([critical], items, 'es')?.startsWith('Un escáner') === true,
    'the prompt follows --lang',
  );

  const md = pendingMarkdown([critical], items, 'en');
  assert(
    md.startsWith('## Pending') && md.includes('- [ ] **Review**'),
    'the report has a checklist section',
  );
  assert(pendingMarkdown([], [], 'en') === '', 'and none when nothing is pending');

  // The CI summary.
  const base = {
    target: '.',
    dateISO: '2026-11-20',
    lang: 'en' as const,
    verdict: 'NOT READY',
    pending: items,
  };
  const priv = ciSummary({ ...base, findings: [critical, web], publicRepo: false });
  assert(
    priv.startsWith('<!-- vibeward:summary findings=1 critical=1 pending=5 -->'),
    'the first line is the marker the Action reads',
  );
  assert(
    priv.includes('RLS is switched off') && priv.includes('supabase/migrations/001.sql:2'),
    'private repository: each finding is named, with where it is',
  );
  const pub = ciSummary({ ...base, findings: [critical], publicRepo: true });
  assert(
    !pub.includes('RLS is switched off') && !pub.includes('001.sql'),
    'public repository: no finding is named or placed — anyone can read the run page',
  );
  assert(
    pub.includes('Security') && pub.includes('| 1 |'),
    'it counts them and points to the Security tab',
  );
  assert(
    !/switched off/.test(pub.slice(pub.indexOf('<details>'))),
    'and the prompt names none either',
  );
  assert(
    !priv.includes('SECRET-EVIDENCE') && !pub.includes('SECRET-EVIDENCE'),
    'evidence, where a secret would be quoted, is never printed',
  );

  // End to end on a folder.
  const dir = mkdtempSync(join(tmpdir(), 'vw-pending-'));
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"devDependencies":{"lovable-tagger":"1"}}');
  writeFileSync(join(dir, 'src', 'Post.tsx'), '<div dangerouslySetInnerHTML={{ __html: b }} />');
  const scanned = scanFolder(dir);
  assert(
    scanned.signals.builder === 'lovable' && scanned.signals.htmlSinks.has(join('src', 'Post.tsx')),
    'a folder scan collects the builder and the sinks',
  );
  rmSync(dir, { recursive: true, force: true });
}

console.log('\n6. Pending items that point at the right files');
{
  const sig = emptySignals();
  // HTML: escaped values and a no-input builder are handled; a raw prop is not.
  collectSignals(
    sig,
    'apps/mcp/src/auth.ts',
    'const page = `<p>${escapeHtml(name)}</p>`; el.innerHTML = page;',
  );
  collectSignals(
    sig,
    'app/layout.tsx',
    '<script dangerouslySetInnerHTML={{ __html: buildAccentBootstrapScript() }} />',
  );
  collectSignals(sig, 'app/post.tsx', '<div dangerouslySetInnerHTML={{ __html: post.body }} />');
  assert(
    [...sig.htmlSinks].join(',') === 'app/post.tsx',
    'only the sink with a raw value is listed',
  );

  // SSRF: a fetch inside the HTML a server sends to the browser is browser code.
  const ssrf = emptySignals();
  collectSignals(
    ssrf,
    'apps/mcp/src/auth.ts',
    "app.get('/authorize', (req, res) => res.send(`<script>fetch(${JSON.stringify(callback)})</script>`));",
  );
  collectSignals(
    ssrf,
    'apps/api/src/routes/proxy.ts',
    "app.post('/proxy', async (req) => { const { url } = req.body; return fetch(url); });",
  );
  assert(
    [...ssrf.dynamicFetch].join(',') === 'apps/api/src/routes/proxy.ts',
    'a fetch in a template sent to the browser is not an SSRF lead; one on the request body is',
  );

  // Ownership: routes that take an id come first, the cut is said, MCP tools count.
  const own = emptySignals();
  for (const name of [
    'app',
    'auth',
    'billing',
    'calendar',
    'categories',
    'alerts',
    'accounts',
    'budgets',
    'dashboard',
    'export',
  ]) {
    collectSignals(own, `apps/api/src/routes/${name}.ts`, `router.get('/${name}', handler);`);
  }
  collectSignals(
    own,
    'apps/api/src/routes/shared-cards.ts',
    "router.post('/shared-cards/:cardId/expenses', handler);",
  );
  collectSignals(
    own,
    'apps/api/src/routes/transactions.ts',
    "router.get('/transactions/:id', (req) => db.tx(req.params.id));",
  );
  collectSignals(
    own,
    'apps/api/src/llm/tools/register.ts',
    "server.tool('get_transactions', schema, handler);",
  );
  collectSignals(
    own,
    'apps/api/src/llm/tools/definitions.ts',
    "export const TOOLS = [{ name: 'get_accounts', description: 'x', parameters: { type: 'object', properties: {} } }];",
  );
  collectSignals(
    own,
    'apps/api/src/llm/tools/helpers.ts',
    'export const fmt = (n: number) => n.toFixed(2);',
  );
  const items = buildPending({ scanned: [], signals: own });
  const routes = items.find((i) => i.id === 'review_server_ownership')!;
  assert(
    new Set(routes.files.slice(0, 2)).has('apps/api/src/routes/shared-cards.ts') &&
      new Set(routes.files.slice(0, 2)).has('apps/api/src/routes/transactions.ts'),
    'routes that take an id from the request are listed first',
  );
  assert(
    routes.files[0] === 'apps/api/src/routes/transactions.ts',
    'the file with the most id-taking routes leads',
  );
  const client = emptySignals();
  collectSignals(
    client,
    'apps/web/src/hooks/use-accounts.ts',
    "const r = await api.get('/accounts/' + id);",
  );
  collectSignals(client, 'apps/web/src/app/page.tsx', "'use client';\nrouter.get('/x', h);");
  collectSignals(
    client,
    '.claude/workflows/report.js',
    "app.get('/x', (req, res) => res.send('ok'));",
  );
  assert(
    client.serverEntry.size === 0,
    'a browser-side api.get, a "use client" file and editor config are not server entry points',
  );
  assert(
    own.serverEntry.has('apps/api/src/llm/tools/register.ts') &&
      own.serverEntry.has('apps/api/src/llm/tools/definitions.ts') &&
      !own.serverEntry.has('apps/api/src/llm/tools/helpers.ts'),
    'MCP tools and chat-model tool definitions are entry points; a helper beside them is not',
  );
  assert(
    routes.files.length === 14,
    'the payload carries every entry point, for an agent to work through',
  );
  assert(
    /and 6 more/.test(pendingMarkdown([], items, 'en')) &&
      /y 6 más/.test(pendingMarkdown([], items, 'es')),
    'and the report says "and N more", in both languages',
  );
}

console.log('\n7. Repeated findings are one finding, and every place is kept');
{
  // Three migrations, each with a SECURITY DEFINER helper of its own and policies dropped for
  // good: what is left at the end repeats one rule in many places. Names are invented.
  const migrations = [1, 2, 3].map((n) => ({
    path: `supabase/migrations/00${n}.sql`,
    content: [
      'CREATE TABLE IF NOT EXISTS orders (id uuid primary key, owner uuid);',
      'ALTER TABLE orders ENABLE ROW LEVEL SECURITY;',
      `DROP POLICY IF EXISTS "own orders" ON orders;`,
      `DROP POLICY IF EXISTS "own items" ON items_${n};`,
      `CREATE OR REPLACE FUNCTION has_role_${n}(r text) RETURNS boolean LANGUAGE sql SECURITY DEFINER AS $$ select true $$;`,
    ].join('\n'),
  }));
  const raw = analyzeMigrations(migrations);
  const grouped = groupRepeated(raw);
  const definer = grouped.filter((f) => f.id === 'security_definer');
  const dropped = grouped.filter((f) => f.id.startsWith('policy_dropped'));
  assert(raw.length > grouped.length, 'the checks still report one finding per place');
  assert(
    definer.length === 1 && definer[0]!.instances?.length === 3 && definer[0]!.meta?.count === 3,
    'three SECURITY DEFINER lines are one finding with three places',
  );
  assert(
    dropped.length === 1 && dropped[0]!.instances?.length === 4,
    'tables left without a policy are one finding, every table kept as a place',
  );
  assert(dropped[0]!.id === 'policy_dropped', 'the group carries the rule id, not the first table');
  assert(
    dropped[0]!.label === 'A policy is dropped from `…`',
    'a name that changes from place to place reads … in the label',
  );
  assert(
    definer[0]!.label.includes('`SECURITY DEFINER`'),
    'a name every place shares stays in the label',
  );
  assert(
    dropped[0]!.instances!.some((p) => p.label.includes('items_2')),
    'each place keeps its own wording',
  );

  const lone = {
    ...raw[0]!,
    id: 'rls_turned_off_x',
    label: 'Row Level Security is switched off on `x`',
  };
  assert(groupRepeated([lone])[0] === lone, 'a finding that fired once is left as it was');
  const high = { ...dropped[0]!, instances: undefined, severity: 'high' as const };
  assert(
    groupRepeated([raw.find((f) => f.id.startsWith('policy_dropped'))!, high]).length === 2,
    'the same wording at another severity is another finding',
  );

  const sarif = JSON.parse(toSarif(grouped, VERSION)) as {
    runs: { results: { ruleId: string }[] }[];
  };
  assert(
    sarif.runs[0]!.results.length === raw.length,
    'the SARIF file still has one result per place',
  );
  assert(
    sarif.runs[0]!.results.some((r) => r.ruleId === 'policy_dropped_items_2'),
    'and each result keeps the id of its place',
  );

  const summary = ciSummary({
    target: '.',
    dateISO: '2026-11-29',
    lang: 'en',
    verdict: 'NEEDS ATTENTION',
    pending: [],
    findings: grouped,
    publicRepo: false,
  });
  assert(
    /\n- \[ \] 🟡 Medium — A policy is dropped from `…`\n/.test(summary),
    'the summary lists the group once, with no count that would untick it when one is fixed',
  );
  assert(
    /\n {2}Files: `supabase\/migrations\/001\.sql`, `supabase\/migrations\/002\.sql`, `supabase\/migrations\/003\.sql`\n/.test(
      summary,
    ),
    'its files go on the line below, without line numbers, like a pending item',
  );
}

done();
