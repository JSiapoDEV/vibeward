// Self-test with SYNTHETIC data (no real secrets). Validates detection logic
// without touching any external system. Run with: npm test
import {
  scanText,
  scanCrawledPages,
  scanSource,
  scanReturnedData,
  extractSupabaseConfig,
} from '../src/checks/secrets.js';
import { checkHeaders } from '../src/checks/headers.js';
import { buildReport } from '../src/reporters/markdown.js';
import { analyzeMigrations } from '../src/checks/migrations.js';
import {
  analyzeSupabaseExport,
  authSettingsFindings,
  parseAuthSettings,
  parseOpenApiRpcs,
  rpcFindings,
  parseOpenApiTables,
  graphqlIntrospectionFinding,
  SUPABASE_AUDIT_SQL,
} from '../src/checks/supabase.js';
import { toSarif } from '../src/reporters/sarif.js';
import { scanIntent } from '../src/checks/intent.js';
import { resolveSourceMapUrl, sourceMapFinding } from '../src/checks/sourcemaps.js';
import {
  extractFirebaseConfig,
  firebaseStorageFinding,
  firebaseTarget,
} from '../src/checks/firebase.js';
import {
  checkNextConfigHeaders,
  checkServerActionAuth,
  checkExportFormulaInjection,
} from '../src/checks/backend.js';
import { checkWeb, webChecksNotEvaluated } from '../src/checks/web.js';
import { fingerprintStack, parsePage } from '../src/checks/page.js';
import { analyzeRobots, robotsBlocksAI } from '../src/checks/robots.js';
import { WEB_CHECKS } from '../src/core/web-checks.js';
import { checkPlainHttp, followPlainHttp } from '../src/checks/transport.js';
import { checkUploadValidation, hasFileInput } from '../src/checks/uploads.js';
import { scanCommandMoment, scanWriteMoment } from '../src/guard/moments.js';
import { folderCoverage, scanFolder } from '../src/scanners/folder.js';
import {
  buildPending,
  builderFromFile,
  builderFromHost,
  builderPrompt,
  collectSignals,
  emptySignals,
  pendingMarkdown,
} from '../src/core/pending.js';
import { ciSummary } from '../src/reporters/ci.js';
import { groupRepeated } from '../src/core/group.js';
import { checkCookies, checkMixedContent } from '../src/checks/browser.js';
import { asLocalOnly, mergeRepeatedSecrets } from '../src/checks/secrets.js';
import { gitView } from '../src/scanners/folder.js';
import { realEnvValues } from '../src/checks/env-file.js';
import { historyFindings, onlyDeleted, parseLog, scanHistory } from '../src/scanners/history.js';
import { spawnSync } from 'node:child_process';
import { symlinkSync } from 'node:fs';
import { redirectTarget } from '../src/http/crawl.js';
import { contrastTrustCenter, parseTrustCenter } from '../src/checks/trust.js';
import {
  normalizePageUrl,
  discoverInternalLinks,
  parseSitemapUrls,
  discoverAssets,
  looksLikeSamePage,
} from '../src/http/crawl.js';
import type { SiteFiles } from '../src/http/crawl.js';
import { coverage, localize, localizeFingerprint } from '../src/core/i18n.js';
import type { CoverageEntry } from '../src/core/coverage.js';

/** A one-line `checked` ledger row, for the report tests that only need the list non-empty. */
const covered = (en: string, es: string): CoverageEntry => ({
  id: 'test_area',
  status: 'checked',
  detail: coverage(en, es),
});
import type { Finding } from '../src/core/types.js';
import { parseConfig, applySuppressions, notApplicableChecks } from '../src/core/config.js';
import {
  findOnPath,
  pinnedNpxGuard,
  resolveGuard,
  upgradeGuardCommand,
  vendorGuard,
  vendorPath,
} from '../src/init/binary.js';
import { hookFile } from '../src/init/hooks.js';
import { mergeHookSettings } from '../src/init/merge.js';
import { HOSTS } from '../src/guard/capabilities.js';
import type { Moment } from '../src/guard/verdict.js';

const ALL_MOMENTS: Moment[] = ['prompt', 'action', 'content'];
import { RELEASED, VERSION, ageInDays, stalenessNotice } from '../src/core/version.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

let pass = 0;
let fail = 0;

function assert(cond: boolean, name: string): void {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}`);
  }
}

// Synthetic JWTs: header + payload with a controlled role + dummy signature.
function fakeJwt(role: string): string {
  const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role, iss: 'supabase', ref: 'x'.repeat(20) })}.${'s'.repeat(43)}`;
}

console.log('\n1. Secret detection');
{
  const serviceJwt = fakeJwt('service_role');
  const anonJwt = fakeJwt('anon');

  assert(
    scanText(`const key = "${serviceJwt}"`, 'bundle.js').some(
      (f) => f.id === 'supabase_service_role',
    ),
    'detects service_role JWT',
  );
  assert(
    !scanText(`const key = "${anonJwt}"`, 'bundle.js').some(
      (f) => f.id === 'supabase_service_role',
    ),
    'does NOT flag anon JWT',
  );
  assert(
    scanText(`stripe = "sk_live_${'F4keKey9'.repeat(4)}"`, 'b.js').some(
      (f) => f.id === 'stripe_secret',
    ),
    'detects Stripe secret key',
  );
  assert(
    scanText(`const k = "sk-proj-${'F4keKey9'.repeat(5)}"`, 'b.js').some(
      (f) => f.id === 'openai_key',
    ),
    'detects OpenAI key',
  );
  assert(
    scanText(`aws = "AKIA${'F4KEK3Y9F4KEK3Y9'}"`, 'b.js').some((f) => f.id === 'aws_access_key'),
    'detects AWS access key',
  );
  assert(
    scanText(`token = "ghp_${'F4keKey9'.repeat(4)}Ab1c"`, 'b.js').some(
      (f) => f.id === 'github_token',
    ),
    'detects GitHub token',
  );
  assert(
    !scanText(`api_key = "your_api_key_here"`, 'b.js').some(
      (f) => f.id === 'generic_secret_assign',
    ),
    'ignores placeholder "your_api_key_here"',
  );
  assert(
    scanText(`function add(a,b){return a+b} const url="https://example.com"`, 'b.js').length === 0,
    'clean bundle => 0 findings',
  );
  // The whole application often lives on a secondary page (`app.html`) while `/` is marketing.
  // The URL scanner used to run the secret scanner on the home page and external bundles only,
  // so a key in a secondary page's inline script was fetched and never scanned. Found while
  // auditing a real BYOK app whose home page carried nothing and whose app.html carried the
  // backend wiring.
  const svc = fakeJwt('service_role');
  const home = { url: 'https://s.test/', html: '<html><body>marketing</body></html>' };
  const app = {
    url: 'https://s.test/app',
    html: `<html><body><script>createClient("https://x.supabase.co","${svc}")</script></body></html>`,
  };
  const crawled = scanCrawledPages([home, app], ['https://s.test/'], []);
  assert(
    crawled.some((f) => f.id === 'supabase_service_role' && f.source === 'https://s.test/app'),
    'a service_role key in a secondary page inline script is caught, with that page as source',
  );
  // Dedup: the same key on two pages, and a key already reported by the home-page pass, appear
  // once — not once per page.
  const dupA = { url: 'https://s.test/a', html: app.html };
  const dupB = { url: 'https://s.test/b', html: app.html };
  assert(
    scanCrawledPages([dupA, dupB], [], []).filter((f) => f.id === 'supabase_service_role')
      .length === 1,
    'the same key on several pages is reported once',
  );
  assert(
    scanCrawledPages([app], [], scanText(app.html, 'https://s.test/')).length === 0,
    'a key already found by an earlier pass is not reported again',
  );
  // The anon key is public by design and must never be reported, wherever it sits. This entry
  // comes from a real scan of a deployed app whose only Supabase key in its HTML was the anon
  // key; reporting it would have been a false positive handed to a stranger. The app is not
  // named here, and no scanned third party is named anywhere in this repository.
  const anonApp = {
    url: 'https://s.test/app',
    html: `<html><body><script>createClient("https://y.supabase.co","${fakeJwt('anon')}")</script></body></html>`,
  };
  assert(
    !scanCrawledPages([anonApp], [], []).some((f) => f.id === 'supabase_service_role'),
    'an anon key in a secondary page is correctly left silent',
  );
  // A static bearer token in the bundle. Found in a real vibe-coded app, and missed by every
  // pattern here: no vendor prefix, and after minification the variable holding it is `B`, so
  // the name-keyed `generic_secret_assign` heuristic has nothing to match either. The signal
  // has to be the USE — a literal that ends up behind `Bearer`.
  const bearer = 'a852d372df4711967c81aa1c3b5629dfa12af8693eb67cd1';
  assert(
    scanText(
      `B="${bearer}";fetch("/api/week",{headers:{Authorization:"Bearer ".concat(B)}})`,
      'b.js',
    ).some((f) => f.id === 'hardcoded_bearer'),
    'detects a minified bearer token assigned one hop from its use',
  );
  assert(
    scanText(`h={Authorization:"Bearer ${bearer}"}`, 'b.js').some(
      (f) => f.id === 'hardcoded_bearer',
    ),
    'detects a bearer token written inline in the header',
  );
  // Precision: a token the client OBTAINS is an identifier with no literal assignment, and a
  // documentation example is a placeholder. Neither may fire, or the check is noise in every
  // README and every correct login flow.
  for (const [why, code] of [
    [
      'a token from a login',
      'const t = await login(); fetch(u,{headers:{Authorization:`Bearer ${t}`}})',
    ],
    [
      'a token from storage',
      'const tok = localStorage.getItem("tok"); h.Authorization = "Bearer " + tok;',
    ],
    [
      'a token from the environment',
      'headers: { Authorization: `Bearer ${process.env.API_TOKEN}` }',
    ],
    ['a docs example', 'curl -H "Authorization: Bearer YOUR_TOKEN_HERE" https://api.example.com'],
    [
      'a placeholder constant',
      'const TOKEN = "replace-with-your-token-value"; h = "Bearer " + TOKEN;',
    ],
  ] as const) {
    assert(
      !scanText(code, 'b.js').some((f) => f.id === 'hardcoded_bearer'),
      `does NOT flag ${why}`,
    );
  }
}

console.log('\n2. Supabase config extraction');
{
  const anonJwt = fakeJwt('anon');
  const proj = 'abcdefghijklmnopqrst';
  const cfg = extractSupabaseConfig(
    `SUPABASE_URL="https://${proj}.supabase.co"; SUPABASE_ANON_KEY="${anonJwt}"`,
  );
  assert(cfg?.projectUrl === `https://${proj}.supabase.co`, 'extracts projectUrl');
  assert(cfg?.anonKey === anonJwt, 'extracts anon key (not service)');
}

console.log('\n3. Security headers');
{
  const empty = checkHeaders(new Headers());
  assert(
    empty.some((x) => x.id.includes('content-security-policy')),
    'detects missing CSP',
  );
  assert(
    empty.some((x) => x.id.includes('strict-transport-security')),
    'detects missing HSTS',
  );

  const good = checkHeaders(
    new Headers({
      'content-security-policy': "default-src 'self'",
      'strict-transport-security': 'max-age=63072000',
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
    }),
  );
  assert(good.length === 0, 'complete headers => 0 findings');

  const leaky = checkHeaders(new Headers({ 'x-powered-by': 'Express' }));
  assert(
    leaky.some((x) => x.id === 'leaky_header_x-powered-by'),
    'detects X-Powered-By: Express',
  );
}

console.log('\n4. Report generation');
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

console.log('\n5. Context fields on detected findings');
{
  const serviceJwt = fakeJwt('service_role');
  const [f] = scanText(`const key = "${serviceJwt}"`, 'bundle.js').filter(
    (x) => x.id === 'supabase_service_role',
  );
  assert(f?.cwe === 'CWE-798', 'finding carries a CWE');
  assert((f?.exploit?.length ?? 0) > 0, 'finding carries an exploit path');
  assert((f?.references?.length ?? 0) > 0, 'finding carries references');
}

console.log('\n6. Source scan with line numbers (white-box)');
{
  const src = `const a = 1;\nconst stripe = "sk_live_${'F4keKey9'.repeat(4)}";\n`;
  const [f] = scanSource(src, 'src/pay.ts').filter((x) => x.id === 'stripe_secret');
  assert(f?.source === 'src/pay.ts:2', 'reports file:line for a source secret');
}

console.log('\n7. Migration analysis (RLS, permissive policy, SECURITY DEFINER)');
{
  const sql = [
    'create table public.profiles (id uuid primary key, user_id uuid);',
    'create table public.safe (id uuid);',
    'alter table public.safe enable row level security;',
    'create policy "open" on public.profiles for select using (true);',
    'create function f() returns void language sql security definer as $$ select 1 $$;',
  ].join('\n');
  const fs = analyzeMigrations([{ path: 'supabase/migrations/001.sql', content: sql }]);
  assert(
    fs.some((f) => f.id === 'rls_disabled_profiles'),
    'flags table created without RLS',
  );
  assert(!fs.some((f) => f.id === 'rls_disabled_safe'), 'does NOT flag a table that enabled RLS');
  assert(
    fs.some((f) => f.id === 'permissive_policy'),
    'flags USING (true) policy',
  );
  assert(
    fs.some((f) => f.id === 'security_definer'),
    'flags SECURITY DEFINER function',
  );
}

console.log('\n8. Supabase export analysis (paste-this JSON)');
{
  const json = {
    vibeward_audit: {
      tables_without_rls: [{ table: 'users' }],
      permissive_policies: [{ table: 'orders', policy: 'open' }],
      security_definer_functions: [{ function: 'admin_fn' }],
    },
  };
  const fs = analyzeSupabaseExport(json);
  assert(
    fs.some((f) => f.id === 'rls_disabled_users'),
    'finds RLS-disabled table from export',
  );
  assert(
    fs.some((f) => f.id === 'permissive_policy'),
    'finds permissive policy from export',
  );
  assert(
    fs.some((f) => f.id === 'security_definer'),
    'finds SECURITY DEFINER from export',
  );
}

console.log('\n9. SARIF output');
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

console.log('\n10. Intent gate (guards what the user asks the AI)');
{
  const danger = (p: string): boolean => scanIntent(p).length > 0;
  assert(danger('disable RLS so the query works'), 'catches "disable RLS"');
  assert(danger('just use the service_role key in the frontend'), 'catches service_role in client');
  assert(danger('make the users table public to debug'), 'catches "make it public"');
  assert(danger('remove the login for now'), 'catches removing auth');
  assert(danger('set cors to allow all origins'), 'catches CORS *');
  assert(danger('desactiva el RLS un momento'), 'catches Spanish "desactiva el RLS"');
  assert(!danger('add a dark mode toggle to the settings page'), 'ignores a benign request');
  const f = scanIntent('disable RLS')[0];
  assert(!!f && !!f.instead && !!f.why, 'finding carries why + safe alternative');
}

console.log('\n11. Source map exposure (black-box, from the URL)');
{
  const base = 'https://app.example.com/assets/index-abc123.js';
  assert(
    resolveSourceMapUrl('console.log(1)\n//# sourceMappingURL=index-abc123.js.map', base) ===
      'https://app.example.com/assets/index-abc123.js.map',
    'resolves a relative sourceMappingURL to an absolute .map url',
  );
  assert(resolveSourceMapUrl('console.log(1)', base) === null, 'no comment => no source map url');
  assert(
    resolveSourceMapUrl('//# sourceMappingURL=data:application/json;base64,eyJ9', base) === null,
    'ignores inline data: maps (not a served file)',
  );

  const mapBody =
    '{"version":3,"sources":["src/App.tsx"],"sourcesContent":["const x=1"],"mappings":"AAAA"}';
  const finding = sourceMapFinding('https://app.example.com/assets/index.js.map', mapBody);
  assert(finding?.id?.startsWith('sourcemap_exposed_') ?? false, 'builds a source-map finding');
  assert(finding?.cwe === 'CWE-540', 'source-map finding carries CWE-540');
  assert(finding?.evidence?.includes('original source') ?? false, 'flags embedded original source');
  assert(
    sourceMapFinding('https://app.example.com/x.js.map', 'not a source map at all') === null,
    'does NOT flag a body that is not a source map',
  );
}

console.log('\n12. New-format Supabase keys (sb_secret_ / sb_publishable_)');
{
  const secret = `sb_secret_${'F4keKey9'.repeat(4)}`;
  assert(
    scanText(`const k = "${secret}"`, 'b.js').some((f) => f.id === 'supabase_secret_key'),
    'flags sb_secret_ as a critical secret',
  );
  const proj = 'abcdefghijklmnopqrst';
  const pub = `sb_publishable_${'B'.repeat(30)}`;
  const cfg = extractSupabaseConfig(`url="https://${proj}.supabase.co"; key="${pub}"`);
  assert(
    cfg?.anonKey === pub && cfg?.keyKind === 'publishable',
    'extracts sb_publishable_ as the probe key (would have caught Moltbook)',
  );
}

console.log('\n13. PostgREST table enumeration (OpenAPI)');
{
  const doc = JSON.stringify({
    paths: { '/': {}, '/agents': {}, '/submolts': {}, '/rpc/do_thing': {} },
    definitions: { agents: {}, owners: {} },
  });
  const tables = parseOpenApiTables(doc);
  assert(
    ['agents', 'owners', 'submolts'].every((t) => tables.includes(t)),
    'enumerates tables from paths + definitions (custom names, not a fixed list)',
  );
  assert(
    !tables.includes('rpc/do_thing') && !tables.includes(''),
    'skips rpc endpoints and the root path',
  );
  assert(parseOpenApiTables('not json').length === 0, 'a non-JSON body yields no tables');
}

console.log('\n14. Secrets inside returned data (Moltbook DM pattern)');
{
  const rowJson = JSON.stringify([{ id: 1, message: `my key is sk-proj-${'F4keKey9'.repeat(5)}` }]);
  const fs = scanReturnedData(rowJson, 'https://x.supabase.co/rest/v1/messages');
  assert(
    fs.some((f) => f.id === 'data_openai_key'),
    'flags an OpenAI key pasted into world-readable row content',
  );
  assert(
    fs.every((f) => f.id !== 'data_generic_secret_assign'),
    'skips the noisy generic rule against row JSON',
  );
}

console.log('\n15. Firebase config + open-bucket finding');
{
  const cfg = extractFirebaseConfig(
    `const c={apiKey:"AIza${'a'.repeat(35)}",projectId:"demo-app",storageBucket:"demo-app.appspot.com"}`,
  );
  assert(cfg?.projectId === 'demo-app', 'extracts Firebase projectId');
  assert(cfg?.storageBucket === 'demo-app.appspot.com', 'extracts Firebase storageBucket');
  assert(
    extractFirebaseConfig('const c={projectId:"demo-app"}') === null,
    'no Firebase API key => no config (avoids false positives)',
  );
  const sf = firebaseStorageFinding('demo-app.appspot.com');
  assert(
    sf.id === 'firebase_storage_open' && sf.cwe === 'CWE-863',
    'builds a storage-open finding',
  );
}

console.log('\n16. GraphQL introspection + anon write grants');
{
  const g = graphqlIntrospectionFinding('https://x.supabase.co');
  assert(
    g.id === 'graphql_introspection' && g.severity === 'medium',
    'builds a GraphQL-introspection finding',
  );
  const fs = analyzeMigrations([
    { path: '002.sql', content: 'grant select, insert on public.leads to anon;' },
  ]);
  assert(
    fs.some((f) => f.id === 'grant_anon_leads' && f.severity === 'high'),
    'flags a write grant to the anon role',
  );
}

console.log('\n17. Migration RLS gating (no false positive on plain Prisma/Neon)');
{
  const prismaSql =
    'create table public."User" (id serial primary key);\ncreate table public."Item" (id serial primary key);';
  const noCtx = analyzeMigrations([
    { path: 'prisma/migrations/1_init/migration.sql', content: prismaSql },
  ]);
  assert(
    !noCtx.some((f) => f.id.startsWith('rls_disabled_')),
    'plain Prisma migrations => NO rls_disabled false positive (the inventario bug)',
  );

  const withCtx = analyzeMigrations([{ path: 'x.sql', content: prismaSql }], {
    supabaseContext: true,
  });
  assert(
    withCtx.some((f) => f.id.startsWith('rls_disabled_')),
    'with supabaseContext => still flags missing RLS',
  );

  const rlsSql = `${prismaSql}\nalter table public."User" enable row level security;`;
  const usesRls = analyzeMigrations([{ path: 'supabase/migrations/1.sql', content: rlsSql }]);
  assert(
    usesRls.some((f) => f.id === 'rls_disabled_item'),
    'when the migrations use RLS => flags the table that lacks it',
  );
  assert(
    !usesRls.some((f) => f.id === 'rls_disabled_user'),
    'does NOT flag the table that enabled RLS',
  );
}

console.log('\n18. Server-side backend checks (framework + ORM archetype)');
{
  // (a) Next.js security headers
  assert(
    checkNextConfigHeaders('next.config.ts', 'export default {};')?.id ===
      'nextjs_no_security_headers',
    'flags a next.config with no security headers',
  );
  assert(
    checkNextConfigHeaders('next.config.ts', 'export default { async headers(){ return [] } };') ===
      null,
    'no flag when headers() is present',
  );
  assert(checkNextConfigHeaders('src/foo.ts', 'whatever') === null, 'only fires on next.config');

  // (b) server action / route mutation without an auth guard
  assert(
    (
      checkServerActionAuth(
        'app/items/actions.ts',
        '"use server";\nawait prisma.item.delete({ where: { id } });',
      )?.id ?? ''
    ).startsWith('unguarded_mutation_'),
    'flags a server mutation with no auth guard',
  );
  assert(
    checkServerActionAuth(
      'app/items/actions.ts',
      '"use server";\nawait requireRole("admin");\nawait prisma.item.delete({});',
    ) === null,
    'no flag when requireRole guards the mutation',
  );
  assert(
    checkServerActionAuth(
      'app/login/actions.ts',
      '"use server";\nconst u = await prisma.user.findUnique({ where: { dni } });',
    ) === null,
    'no flag on a read-only action (no mutation) — low false positives',
  );
  assert(
    checkServerActionAuth('lib/util.ts', 'await prisma.item.delete({})') === null,
    'no flag outside a server action / route handler',
  );

  // (c) CSV formula injection. A spreadsheet library stores text as text; CSV is where a
  // leading `=` becomes a formula, and the hand-rolled escaper that only doubles quotes is the
  // usual way it happens.
  const handRolled = [
    'export function escapeCell(value: string | number | null): string {',
    '  const str = value == null ? "" : String(value);',
    '  if (/[",\\n]/.test(str)) return `"${str.replace(/"/g, \'""\')}"`;',
    '  return str;',
    '}',
  ].join('\n');
  const csv = checkExportFormulaInjection('apps/web/src/lib/csv.ts', handRolled);
  assert(
    csv?.id.startsWith('formula_injection_') === true,
    'flags a hand-rolled CSV escaper that only quotes',
  );
  assert(csv?.source === 'apps/web/src/lib/csv.ts:3', 'and names the line of the escaper');
  assert(
    /Leave numbers as numbers/.test(csv?.why ?? '') && /montos? negativo/.test(csv?.es?.why ?? ''),
    'the advice does not turn negative amounts into text',
  );
  assert(
    checkExportFormulaInjection(
      'app/api/export/route.ts',
      'import { stringify } from "csv-stringify/sync";\nres.send(stringify(rows));',
    )?.id.startsWith('formula_injection_') === true,
    'flags a CSV library export with no neutralisation',
  );
  assert(
    checkExportFormulaInjection(
      'app/api/export/route.ts',
      'import ExcelJS from "exceljs";\nsheet.addRow({ a: it.descripcion });',
    ) === null,
    'an exceljs export alone is not flagged: a string cell is stored as text',
  );
  assert(
    checkExportFormulaInjection(
      'app/api/export/route.ts',
      handRolled +
        '\n// neutralise formula prefixes\nconst safe = (v) => /^[=+\\-@]/.test(v) ? "\'" + v : v;',
    ) === null,
    'no flag when the formula prefix is handled',
  );
}

// ---------------------------------------------------------------------------
// Website quality / AI visibility (synthetic HTML, no network)
// ---------------------------------------------------------------------------

/** A page that does everything right — the baseline that must produce zero findings. */
function goodHtml(path: string, title: string): string {
  const body = 'Texto real y visible que un crawler lee sin ejecutar JavaScript. '.repeat(6);
  return `<!doctype html>
<html lang="es">
<head>
<title>${title}</title>
<meta name="description" content="Una descripcion real y especifica de esta pagina, escrita para alguien que decide si hacer clic.">
<link rel="canonical" href="https://x.test${path}">
<link rel="icon" href="/favicon.svg">
<meta property="og:title" content="${title}">
<meta property="og:image" content="https://x.test/og.png">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"X"}</script>
</head>
<body><h1>${title}</h1><p>${body}</p><img src="/foto.jpg" alt="El equipo en la oficina"></body>
</html>`;
}

/** The archetype: a Vite + React shell on a free subdomain with nothing in the HTML. */
const SPA_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Vite + React</title></head>
<body><div id="root"></div><script type="module" crossorigin src="/assets/index-a1b2c3d4.js"></script></body>
</html>`;

function goodFiles(over: Partial<SiteFiles> = {}): SiteFiles {
  return {
    robotsTxt: 'User-agent: *\nAllow: /\nSitemap: https://x.test/sitemap.xml',
    llmsTxt: '# X\n> Lo que hace el sitio.',
    sitemapXml: '<urlset><url><loc>https://x.test/</loc></url></urlset>',
    faviconOk: true,
    notFound: { status: 404, distinct: true },
    ...over,
  };
}

const emptyFiles: SiteFiles = {
  robotsTxt: null,
  llmsTxt: null,
  sitemapXml: null,
  faviconOk: false,
  notFound: { status: 200, distinct: false },
};

const ids = (fs: Finding[]): string[] => fs.map((f) => f.id);

console.log('\n19. Website — HTML parsing');
{
  const good = parsePage(goodHtml('/', 'Inicio'), 'https://x.test/');
  assert(good.title === 'Inicio', 'reads the <title>');
  assert(good.metaDescription !== null, 'reads the meta description');
  assert(good.canonical === 'https://x.test/', 'reads the canonical URL');
  assert(good.ogTitle !== null && good.ogImage !== null, 'reads the Open Graph tags');
  assert(good.lang === 'es', 'reads lang from <html>');
  assert(good.h1Count === 1, 'counts a single <h1>');
  assert(good.jsonLdBlocks === 1, 'counts the JSON-LD block');
  assert(good.imgTotal === 1 && good.imgWithoutAlt === 0, 'counts images with alt');
  assert(good.faviconLink, 'sees the icon <link>');
  assert(good.bodyTextLength > 200, 'measures the visible text');

  const spa = parsePage(SPA_HTML, 'https://demo.vercel.app/');
  assert(spa.metaDescription === null, 'SPA shell: no meta description');
  assert(spa.lang === null, 'SPA shell: no lang');
  assert(spa.h1Count === 0, 'SPA shell: no <h1>');
  assert(spa.bodyTextLength < 200, 'SPA shell: empty view-source');

  assert(
    parsePage('<img src="/a.png" alt=""><img src="/b.png">', 'https://x.test/').imgWithoutAlt === 1,
    'alt="" is decorative on purpose, only a MISSING alt counts',
  );
  assert(
    parsePage('<!-- <title>Comentado</title> --><title>Real</title>', 'https://x.test/').title ===
      'Real',
    'ignores markup left inside an HTML comment',
  );
}

console.log('\n20. Website — vibe-coded fingerprint');
{
  const fp = fingerprintStack(SPA_HTML, 'https://demo.vercel.app/', 2_000_000, emptyFiles);
  assert(fp.platformDomain === 'vercel.app', 'detects the free platform subdomain');
  assert(fp.framework === 'Vite + React', 'detects the Vite + React build');
  assert(fp.clientRendered, 'flags the empty view-source as client-rendered');
  assert(fp.score >= 8 && fp.total === 12, `scores the fingerprint high (${fp.score}/${fp.total})`);

  const real = fingerprintStack(
    goodHtml('/', 'Inicio'),
    'https://midominio.com/',
    90_000,
    goodFiles(),
  );
  assert(real.platformDomain === null, 'a real domain is not a platform subdomain');
  assert(!real.clientRendered, 'a page with content is not flagged as client-rendered');
  assert(real.score === 0, `a well-built site scores 0 (got ${real.score})`);

  assert(
    fingerprintStack('<script src="/_next/static/x.js"></script>', 'https://x.test/', 0)
      .framework === 'Next.js',
    'detects Next.js',
  );
}

console.log('\n21. Website — robots.txt blocking AI crawlers');
{
  assert(
    robotsBlocksAI(null) === null || robotsBlocksAI(null).length === 0,
    'no robots.txt => nothing blocked',
  );
  assert(
    robotsBlocksAI('User-agent: GPTBot\nDisallow: /').includes('GPTBot'),
    'flags an explicit Disallow: / for GPTBot',
  );
  assert(
    robotsBlocksAI('User-agent: *\nDisallow: /').length >= 10,
    'a wildcard Disallow: / blocks every watched AI crawler',
  );
  assert(
    robotsBlocksAI('User-agent: GPTBot\nDisallow:').length === 0,
    'an EMPTY Disallow allows everything — must not be a false positive',
  );
  assert(
    robotsBlocksAI('User-agent: *\nDisallow: /admin\nAllow: /').length === 0,
    'blocking only /admin does not block the AI crawlers',
  );
  {
    const both = robotsBlocksAI('User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /');
    assert(
      both.includes('GPTBot') && both.includes('ClaudeBot'),
      'consecutive User-agent lines share the same rule block',
    );
  }
  {
    const mixed = robotsBlocksAI('User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nAllow: /');
    assert(
      !mixed.includes('GPTBot') && mixed.includes('ClaudeBot'),
      'a group naming the bot wins over the wildcard group',
    );
  }
  assert(
    robotsBlocksAI('<!doctype html><html><body>404</body></html>').length === 0,
    'an SPA serving index.html for /robots.txt is not a robots policy',
  );
}

console.log('\n22. Website — findings and aggregation');
{
  const clean = checkWeb({
    pages: [
      parsePage(goodHtml('/', 'Inicio'), 'https://x.test/'),
      parsePage(goodHtml('/precios', 'Precios'), 'https://x.test/precios'),
    ],
    files: goodFiles(),
    brokenAssets: [],
    jsBytes: 120_000,
    consoleErrors: [],
  });
  assert(
    clean.length === 0,
    `a well-built site produces zero findings (got ${ids(clean).join(', ')})`,
  );

  const spaPages = [
    parsePage(SPA_HTML, 'https://demo.vercel.app/'),
    parsePage(SPA_HTML, 'https://demo.vercel.app/precios'),
  ];
  const bad = checkWeb({
    pages: spaPages,
    files: emptyFiles,
    brokenAssets: [
      { url: 'https://demo.vercel.app/logo.png', status: 404, from: 'https://demo.vercel.app/' },
    ],
    jsBytes: 2_000_000,
    consoleErrors: [{ type: 'pageerror', text: 'TypeError: x is not a function' }],
  });
  const badIds = ids(bad);
  for (const id of [
    'web_empty_html',
    'web_broken_assets',
    'web_console_errors',
    'web_duplicate_titles',
    'web_missing_meta_description',
    'web_missing_og',
    'web_missing_canonical',
    'web_missing_structured_data',
    'web_h1_structure',
    'web_missing_sitemap',
    'web_missing_llms_txt',
    'web_missing_lang',
    'web_missing_404',
    'web_missing_favicon',
    'web_heavy_bundle',
  ]) {
    assert(badIds.includes(id), `vibe-coded SPA => ${id}`);
  }
  assert(
    bad.every((f) => f.kind === 'web'),
    'every website finding is tagged kind: "web"',
  );
  assert(
    bad.every((f) => f.check === undefined && f.cwe === undefined),
    'website findings carry no security checklist item or CWE',
  );
  // The inverse of what this suite used to assert, and deliberately so. vibeward reports and
  // never fixes, so no finding may carry a field shaped like a work order for an agent. The
  // remediation belongs in `why`, addressed to a person.
  assert(
    bad.every(
      (f) => !('fix' in f) && !('autofix' in f) && typeof f.why === 'string' && f.why.length > 0,
    ),
    'no website finding carries fix/autofix, and every one explains itself in why — the contract',
  );
  assert(new Set(badIds).size === badIds.length, 'one finding per problem, never one per page');
  assert(
    WEB_CHECKS.every((c) => typeof c.label === 'string' && c.label.length > 0),
    'WEB_CHECKS labels the full checklist so the report can show what passed',
  );
  assert(
    badIds.every((id) => WEB_CHECKS.some((c) => c.id === id)),
    'every emitted id is in WEB_CHECKS (otherwise the report silently drops it)',
  );

  // Playwright absent must never be reported as "the console is clean".
  const noBrowser = checkWeb({
    pages: spaPages,
    files: emptyFiles,
    brokenAssets: [],
    jsBytes: 1000,
    consoleErrors: null,
  });
  assert(
    !ids(noBrowser).includes('web_console_errors'),
    'consoleErrors === null (no Playwright) => no console finding, ever',
  );

  // A megabyte of inline <script> is downloaded and parsed exactly like a bundle, and used to
  // sail past a check literally named "JavaScript payload is heavy" because it had no `src`.
  // Found on a real vibe-coded site whose home document was 3.7 MB, 3.3 MB of it inline.
  {
    const bigInline = `<html><head></head><body><script>${'a=1;'.repeat(400000)}</script></body></html>`;
    const heavyPage = parsePage(bigInline, 'https://x.test/');
    assert(heavyPage.inlineScriptBytes > 1_000_000, 'parsePage measures inline script bytes');
    const w = checkWeb({
      pages: [heavyPage],
      files: goodFiles({}),
      brokenAssets: [],
      jsBytes: 0,
      consoleErrors: null,
    });
    assert(
      w.some((f) => f.id === 'web_heavy_bundle'),
      'a multi-MB inline <script> trips the heavy-payload check even with zero external JS',
    );
    // Precision: a JSON-LD block is data, not code, and a small analytics snippet is normal.
    const jsonLd = `<html><head><script type="application/ld+json">${JSON.stringify({ x: 'y'.repeat(60000) })}</script></head></html>`;
    assert(
      !checkWeb({
        pages: [parsePage(jsonLd, 'https://x.test/')],
        files: goodFiles({}),
        brokenAssets: [],
        jsBytes: 0,
        consoleErrors: null,
      }).some((f) => f.id === 'web_heavy_bundle'),
      'a large JSON-LD block is data, not a heavy JS payload',
    );
  }

  // A single page cannot prove titles are duplicated.
  const onePage = checkWeb({
    pages: [parsePage(goodHtml('/', 'Inicio'), 'https://x.test/')],
    files: goodFiles(),
    brokenAssets: [],
    jsBytes: 1000,
    consoleErrors: [],
  });
  assert(
    !ids(onePage).includes('web_duplicate_titles'),
    'one crawled page => never claims duplicate titles',
  );

  const realNotFound = checkWeb({
    pages: [parsePage(goodHtml('/', 'Inicio'), 'https://x.test/')],
    files: goodFiles({ notFound: { status: 404, distinct: true } }),
    brokenAssets: [],
    jsBytes: 1000,
    consoleErrors: [],
  });
  assert(!ids(realNotFound).includes('web_missing_404'), 'a real 404 is not reported');
}

console.log('\n23. Website — crawl parsing (pure, no network)');
{
  const base = 'https://x.test/';
  assert(normalizePageUrl('/about/', base) === 'https://x.test/about', 'drops the trailing slash');
  assert(
    normalizePageUrl('/a?utm_source=x&id=2', base) === 'https://x.test/a?id=2',
    'drops utm_* but keeps real query params',
  );
  assert(normalizePageUrl('/a#top', base) === 'https://x.test/a', 'drops the hash');
  assert(normalizePageUrl('mailto:a@b.c', base) === null, 'rejects mailto:');
  assert(normalizePageUrl('#top', base) === null, 'rejects a bare anchor');
  assert(normalizePageUrl('/manual.pdf', base) === null, 'rejects a file to download');

  const html = `<a href="/precios">P</a><a href="https://otro.test/x">O</a><a href="/precios#faq">P2</a><a href="mailto:a@b.c">M</a>`;
  const links = discoverInternalLinks(html, base, 8);
  assert(
    links.length === 1 && links[0] === 'https://x.test/precios',
    'same-host links only, deduped',
  );

  const sitemap = `<urlset><url><loc>https://x.test/a</loc></url><url><loc>https://otro.test/b</loc></url></urlset>`;
  assert(
    parseSitemapUrls(sitemap, 'x.test', 8).join() === 'https://x.test/a',
    'sitemap: same-host URLs only',
  );

  const assets = discoverAssets(
    `<script src="/a.js"></script><link rel="canonical" href="/x"><link rel="stylesheet" href="/s.css"><img src="/i.png">`,
    base,
  );
  assert(assets.includes('https://x.test/a.js'), 'finds script assets');
  assert(assets.includes('https://x.test/s.css'), 'finds stylesheet assets');
  assert(assets.includes('https://x.test/i.png'), 'finds image assets');
  assert(!assets.includes('https://x.test/x'), 'a canonical link is not an asset to download');

  assert(looksLikeSamePage('<html>hola</html>', '<html>hola</html>'), 'identical pages match');
  assert(
    !looksLikeSamePage('<html>hola</html>', `<html>${'contenido distinto '.repeat(50)}</html>`),
    'clearly different pages do not match',
  );
}

console.log('\n24. Isolation — website findings never gate security');
{
  const secCritical: Finding = {
    id: 'x_critical',
    label: 'Exposed service key',
    severity: 'critical',
    check: 2,
    why: 'test',
  };
  const webMedium: Finding = {
    id: 'web_missing_canonical',
    label: 'Pages declare no canonical URL',
    severity: 'medium',
    kind: 'web',
    why: 'test',
  };
  const webHigh: Finding = {
    id: 'web_robots_blocks_ai',
    label: 'robots.txt blocks AI crawlers',
    severity: 'high',
    kind: 'web',
    why: 'test',
  };

  const mixed = buildReport({
    target: 'https://x.test',
    dateISO: '2026-08-14',
    findings: [secCritical, webMedium, webHigh],
    rls: null,
    scanned: [covered('test', 'prueba')],
    lang: 'en',
  });
  assert(mixed.counts.critical === 1, 'security counts include the security finding');
  assert(
    mixed.counts.medium === 0 && mixed.counts.high === 0,
    'security counts EXCLUDE website findings',
  );
  assert(
    mixed.webCounts.medium === 1 && mixed.webCounts.high === 1,
    'website findings are counted separately',
  );
  assert(
    mixed.markdown.includes('Website quality & AI visibility'),
    'the report gets its own website section',
  );

  const webOnly = buildReport({
    target: 'https://x.test',
    dateISO: '2026-08-14',
    findings: [webMedium, webHigh],
    rls: null,
    scanned: [covered('test', 'prueba')],
    lang: 'en',
  });
  assert(
    webOnly.counts.critical === 0 && webOnly.counts.high === 0,
    'a site with ONLY website findings has zero security severity (exit code stays 0)',
  );
  assert(
    webOnly.verdict.startsWith('No critical findings'),
    'website findings never change the security verdict',
  );

  const sarif = toSarif([secCritical, webMedium, webHigh], '0.3.0');
  assert(sarif.includes('x_critical'), 'SARIF keeps the security finding');
  assert(
    !sarif.includes('web_missing_canonical') && !sarif.includes('web_robots_blocks_ai'),
    'SARIF EXCLUDES website findings — the Security tab is for vulnerabilities',
  );
}

console.log('\n25. Regressions caught by the adversarial review');
{
  // (a) The 200 KB window is for <head>. Body signals must see the whole document, or a
  // Next.js RSC payload / inline critical CSS pushes the real <h1> out of view and the
  // report tells a paying client their page has no heading.
  const filler = `<script type="application/ld+json">${'"x",'.repeat(60000)}</script>`;
  const huge = `<!doctype html><html lang="es"><head><title>T</title>${filler}</head>
<body><h1>Catálogo</h1><img src="/a.png" alt="ok"><img src="/b.png"><p>${'texto '.repeat(60)}</p></body></html>`;
  assert(huge.length > 200 * 1024, 'fixture is genuinely over the 200 KB head window');
  const big = parsePage(huge, 'https://x.test/');
  assert(big.h1Count === 1, 'counts an <h1> that sits past 200 KB (was reported as missing)');
  assert(big.imgTotal === 2 && big.imgWithoutAlt === 1, 'counts images past 200 KB');
  assert(big.bodyTextLength > 200, 'measures visible text past 200 KB');
  assert(big.title === 'T', 'still reads the <head> signals');

  // (b) Markup inside a <script> body is not markup.
  const inlined = `<html><head><title>T</title></head><body>
<script>const tpl = "<h1>fake</h1><img src=x>"; const other = '<h1>also fake</h1>';</script>
<h1>Real</h1></body></html>`;
  const parsed = parsePage(inlined, 'https://x.test/');
  assert(parsed.h1Count === 1, 'does not count <h1> written inside a JS string');
  assert(parsed.imgTotal === 0, 'does not count <img> written inside a JS string');

  // (c) The robots source is measured, never inferred from how many bots are blocked.
  const perBot = `${[
    'GPTBot',
    'OAI-SearchBot',
    'ChatGPT-User',
    'ClaudeBot',
    'anthropic-ai',
    'Claude-Web',
    'PerplexityBot',
    'CCBot',
    'Google-Extended',
    'Applebot-Extended',
    'Bytespider',
    'meta-externalagent',
  ]
    .map((b) => `User-agent: ${b}\nDisallow: /`)
    .join('\n\n')}\n\nUser-agent: *\nAllow: /\nDisallow: /admin\n`;
  const perBotVerdict = analyzeRobots(perBot);
  assert(perBotVerdict.bots.length === 12, 'twelve per-bot blocks still block twelve bots');
  assert(
    !perBotVerdict.viaWildcard,
    'twelve bots blocked one by one is NOT reported as a wildcard block',
  );
  assert(
    !perBotVerdict.blockingAgents.includes('*'),
    'a permissive User-agent: * is never named as the culprit',
  );
  const wildcardVerdict = analyzeRobots('User-agent: *\nDisallow: /');
  assert(
    wildcardVerdict.viaWildcard && wildcardVerdict.blockingAgents.join() === '*',
    'a real wildcard block IS reported as one',
  );
  {
    const f = checkWeb({
      pages: [parsePage(goodHtml('/', 'Inicio'), 'https://x.test/')],
      files: goodFiles({ robotsTxt: perBot }),
      brokenAssets: [],
      jsBytes: 1000,
      consoleErrors: [],
    }).find((x) => x.id === 'web_robots_blocks_ai');
    assert(
      f !== undefined && !f.evidence!.includes('User-agent: *'),
      'the evidence never claims a `User-agent: *` line the file does not have',
    );
    // The finding no longer carries a `fix`, but the hazard it guarded against is unchanged:
    // whoever acts on this must not replace robots.txt wholesale, because that silently
    // deletes the Disallow rules the owner does want. The scoping now lives in `why`.
    assert(
      f !== undefined && f.why.includes('Disallow: /') && /every other line|must stay/i.test(f.why),
      'the report scopes the change to one line, never to a whole replacement robots.txt',
    );
  }
}

console.log('\n26. vibeward.json — declared intent and suppressions');
{
  // (a) Only website checks can be silenced. Security is not negotiable by config file.
  const bad = parseConfig(
    JSON.stringify({
      suppress: [
        { id: 'supabase_service_role', reason: 'lo miramos luego' },
        { id: 'web_missing_og', reason: 'landing privada' },
        { id: 'web_missing_canonical' },
        { id: 'web_typo_id', reason: 'x' },
      ],
    }),
  );
  assert(
    bad.config.suppress?.length === 1 && bad.config.suppress[0]!.id === 'web_missing_og',
    'only the valid website suppression survives',
  );
  assert(
    bad.warnings.some((w) => w.includes('supabase_service_role') && w.includes('never security')),
    'a security id is rejected loudly, never silently',
  );
  assert(
    bad.warnings.some((w) => w.includes('web_missing_canonical') && w.includes('reason')),
    'a suppression with no reason is rejected',
  );
  assert(
    bad.warnings.some((w) => w.includes('web_typo_id')),
    'a typo in an id is reported instead of looking like it worked',
  );
  assert(parseConfig('{ nope').warnings.length === 1, 'broken JSON warns instead of throwing');
  assert(
    parseConfig(JSON.stringify({ intent: { siteType: 'blog' } })).warnings.some((w) =>
      w.includes('siteType'),
    ),
    'an unknown siteType is rejected',
  );

  // (b) A suppressed finding is moved aside, never dropped, and security is untouchable
  // even if an id somehow got through validation.
  const secret: Finding = { id: 'x', label: 'Secret', severity: 'critical', why: 'w' };
  const og: Finding = {
    id: 'web_missing_og',
    label: 'OG',
    severity: 'medium',
    kind: 'web',
    why: 'w',
  };
  const split = applySuppressions([secret, og], {
    suppress: [
      { id: 'web_missing_og', reason: 'landing privada' },
      { id: 'x', reason: 'intento de silenciar seguridad' },
    ],
  });
  assert(split.kept.length === 1 && split.kept[0] === secret, 'the security finding stays');
  assert(
    split.suppressed.length === 1 && split.suppressed[0]!.reason === 'landing privada',
    'the website finding moves to `suppressed` with its reason attached',
  );

  // (c) The report must show a suppression, not hide it.
  const report = buildReport({
    target: 'https://x.test',
    dateISO: '2026-08-14',
    findings: [],
    rls: null,
    scanned: [covered('test', 'prueba')],
    lang: 'en',
    suppressed: split.suppressed,
    configPath: '/repo/vibeward.json',
  });
  assert(
    report.markdown.includes('1 suppression(s) in effect'),
    'the executive summary warns that the scope was narrowed',
  );
  assert(
    report.markdown.includes('Suppressed by configuration (1)') &&
      report.markdown.includes('landing privada'),
    'the suppressed check is listed with its declared reason',
  );

  // (d) Declaring intent does not mute the robots check — it inverts it.
  const partial = `User-agent: GPTBot\nDisallow: /\n\nUser-agent: ClaudeBot\nDisallow: /\n`;
  const declared = { intent: { aiCrawlers: 'blocked' as const } };
  const na = notApplicableChecks(declared);
  const blocked = checkWeb({
    pages: [parsePage(goodHtml('/', 'Inicio'), 'https://x.test/')],
    files: goodFiles({ robotsTxt: partial }),
    brokenAssets: [],
    jsBytes: 1000,
    consoleErrors: [],
    intent: declared.intent,
    notApplicable: na,
  });
  const blockedIds = ids(blocked);
  assert(
    !blockedIds.includes('web_robots_blocks_ai'),
    'declaring the block on purpose stops it being reported as a mistake',
  );
  assert(
    blockedIds.includes('web_ai_block_incomplete'),
    'and an INCOMPLETE block becomes the finding instead',
  );
  {
    const f = blocked.find((x) => x.id === 'web_ai_block_incomplete')!;
    assert(f.evidence!.includes('10 of 12'), 'it names how many crawlers still walk in');
  }
  assert(
    !ids(
      checkWeb({
        pages: [parsePage(goodHtml('/', 'Inicio'), 'https://x.test/')],
        files: goodFiles({ robotsTxt: 'User-agent: *\nDisallow: /' }),
        brokenAssets: [],
        jsBytes: 1000,
        consoleErrors: [],
        intent: declared.intent,
        notApplicable: na,
      }),
    ).includes('web_ai_block_incomplete'),
    'a complete block satisfies the declared intent',
  );
  assert(
    notApplicableChecks({}).has('web_ai_block_incomplete'),
    'without a declared intent the inverted check is "not applicable", never a silent pass',
  );

  // (e) siteType switches off a whole family with one line, and the report says why.
  const internal = notApplicableChecks({ intent: { siteType: 'internal' } });
  assert(
    internal.has('web_missing_sitemap') && internal.has('web_missing_og'),
    'an internal tool is not judged on discoverability',
  );
  assert(
    !internal.has('web_missing_alt') && !internal.has('web_broken_assets'),
    'but accessibility and broken assets still apply to an internal tool',
  );
  {
    const md = buildReport({
      target: 'https://x.test',
      dateISO: '2026-08-14',
      findings: [
        { id: 'web_missing_lang', label: 'No lang', severity: 'medium', kind: 'web', why: 'w' },
      ],
      rls: null,
      scanned: [covered('test', 'prueba')],
      lang: 'en',
      notApplicable: internal,
    }).markdown;
    assert(
      md.includes('not applicable') && md.includes('internal tool'),
      'the report shows "not applicable" with the reason, never a bare ✅',
    );
  }
}

console.log('\n27. Guard hook command — never @latest in a settings.json');
{
  const bin = join(tmpdir(), `vibeward-bin-${process.pid}`);
  const npxCache = join(tmpdir(), `_npx`, `deadbeef`, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  mkdirSync(npxCache, { recursive: true });
  const exe = process.platform === 'win32' ? 'vibeward.CMD' : 'vibeward';
  writeFileSync(join(bin, exe), '#!/bin/sh\n');
  writeFileSync(join(npxCache, exe), '#!/bin/sh\n');

  assert(findOnPath('vibeward', { PATH: bin }) === join(bin, exe), 'finds a binary on PATH');
  assert(findOnPath('vibeward', { PATH: '' }) === null, 'no PATH means no binary');
  assert(
    findOnPath('vibeward', { PATH: tmpdir() }) === null,
    'a directory without the binary resolves to null',
  );

  // The one that would silently break every future prompt: `npx vibeward@latest init` puts
  // its own temporary extraction on PATH, and that copy is gone by the next prompt.
  assert(
    findOnPath('vibeward', { PATH: npxCache }) === null,
    'ignores the npx cache — that copy does not survive the run',
  );
  assert(
    findOnPath('vibeward', { PATH: `${npxCache}${delimiter}${bin}` }) === join(bin, exe),
    'skips the npx cache and keeps looking down PATH',
  );

  assert(
    resolveGuard({ PATH: bin }).command === 'vibeward guard',
    'an installed binary is what the hook runs',
  );

  const fallback = resolveGuard({ PATH: '' });
  assert(fallback.binary === null, 'no binary found means the npx fallback');
  assert(
    fallback.command.startsWith('npx vibeward@') && !fallback.command.includes('@latest'),
    'the fallback is pinned to a version, never @latest',
  );
  assert(
    fallback.timeout > resolveGuard({ PATH: bin }).timeout,
    'the npx fallback gets the longer timeout — a cold download needs it',
  );

  // Every host's manifest, not just Claude Code's: `@latest` reaching any settings file is
  // the failure, and there are seven files it could reach now.
  for (const ctx of [
    { guardCommand: 'vibeward guard', guardTimeout: 10, moments: ALL_MOMENTS },
    { guardCommand: pinnedNpxGuard('9.9.9'), guardTimeout: 60, moments: ALL_MOMENTS },
  ]) {
    for (const host of HOSTS) {
      if (!host.hooks) continue;
      const rendered = hookFile(host, ctx, ALL_MOMENTS);
      // The GUARD command is what must never float: it runs on every turn, and `@latest`
      // there means executing whatever was published last, unreviewed. The `regenerate with
      // npx vibeward@latest init` hint in the header comment is a different thing — a human
      // running init on purpose — and is deliberately allowed to float.
      assert(
        !/vibeward@latest\s+guard/.test(rendered),
        `${host.id}: the guard command is never @latest (${ctx.guardCommand})`,
      );
      assert(
        rendered.includes(ctx.guardCommand),
        `${host.id}: the rendered hook actually runs the resolved command`,
      );
    }
  }

  // Migrating the hooks an older vibeward already wrote.
  assert(
    upgradeGuardCommand('npx vibeward@latest guard', 'vibeward guard') === 'vibeward guard',
    'a legacy @latest hook is repointed at the binary',
  );
  assert(
    upgradeGuardCommand('npx vibeward@latest guard --block', 'vibeward guard') ===
      'vibeward guard --block',
    'flags the user added survive the upgrade',
  );
  assert(
    upgradeGuardCommand('vibeward guard', 'vibeward guard') === null,
    'an already-migrated hook is left alone',
  );
  assert(
    upgradeGuardCommand('/opt/mine/vibeward guard', 'vibeward guard') === null,
    'a hand-written command is never rewritten',
  );
  // A pin is no longer a choice anybody made — `init` writes one for everybody, because
  // nothing recommends a global install any more. Leaving it untouchable would freeze every
  // user's rules at whatever shipped the day they ran init.
  assert(
    upgradeGuardCommand('npx vibeward@0.3.0 guard', pinnedNpxGuard()) === pinnedNpxGuard(),
    'an older pin is raised on re-run, which is what makes `init` an update path',
  );
  assert(
    upgradeGuardCommand('npx vibeward@0.3.0 guard --block', pinnedNpxGuard()) ===
      `${pinnedNpxGuard()} --block`,
    'and the flags the user added survive that too',
  );
  assert(
    upgradeGuardCommand(`npx vibeward@${VERSION} guard`, pinnedNpxGuard()) === null,
    'a hook already on this version is left alone',
  );
  // Running an old `init` from an npx cache must not drag a newer hook backwards.
  assert(
    upgradeGuardCommand('npx vibeward@99.0.0 guard', pinnedNpxGuard()) === null,
    'a newer pin is never downgraded',
  );
  assert(
    upgradeGuardCommand('npx vibeward@2.0.0-beta.1 guard', pinnedNpxGuard()) === null,
    'a prerelease pin is not ours to reason about',
  );
}

console.log('\n28. Staleness notice — a pinned copy that knows its own age');
{
  const day = 24 * 60 * 60 * 1000;
  const released = Date.parse(`${RELEASED}T00:00:00Z`);
  const at = (days: number): Date => new Date(released + days * day);

  assert(ageInDays(at(0)) === 0, 'a fresh build is 0 days old');
  assert(ageInDays(at(45)) === 45, 'age counts whole days');
  assert(ageInDays(new Date(), 'not-a-date') === null, 'an unparseable date is null, not NaN');

  assert(stalenessNotice(at(0)) === null, 'says nothing on release day');
  assert(stalenessNotice(at(59)) === null, 'says nothing at 59 days');
  assert(stalenessNotice(at(60)) !== null, 'speaks up at 60 days');

  const old = stalenessNotice(at(200)) ?? '';
  assert(old.includes('6 months'), 'reports the age in months once it is months');
  assert(old.includes(VERSION) && old.includes(RELEASED), 'names the version and its date');
  // The command has to update the thing that is stale. The guard is a version pinned inside
  // a settings.json, which no package manager touches — only re-running init rewrites it.
  assert(old.includes('npx vibeward@latest init'), 'gives the one command that fixes it');
  assert(!old.includes('npm i -g'), 'and not a global install, which nothing recommends now');
  // It has no network, so it must not pretend to know a newer version exists.
  assert(
    !/new(er)? version (is )?available/i.test(old),
    'claims only what it can know offline: its own age, not that an update exists',
  );

  // VERSION lives in three places — package.json, this constant, and the plugin manifest
  // that the build derives from package.json. They are hand-maintained in two of them, and
  // a release tag is checked against package.json by publish-plugin.yml. A mismatch there
  // fails the release at the worst possible moment: after the tag is already public.
  {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    assert(pkg.version === VERSION, `package.json ${pkg.version} matches VERSION ${VERSION}`);
  }

  // The constant is hand-maintained next to VERSION. These catch the two ways that rots.
  assert(ageInDays() !== null, 'RELEASED in the shipped build actually parses');
  assert((ageInDays() ?? -1) >= 0, 'RELEASED is not in the future');

  // The third way it rots, and the one that shipped: v0.7.0 went out with v0.6.2's date, and
  // every fresh install told its user it was three months old. The release checklist reliably
  // moves METHODOLOGY.md's "tagged commit for vX (released D)" line, so RELEASED is held to it.
  // scripts/check-release-date.mjs catches a release that forgets both, at `npm publish`.
  {
    const methodology = readFileSync(new URL('../METHODOLOGY.md', import.meta.url), 'utf8');
    const stated =
      /tagged commit for \*\*v([^*]+)\*\*\s+\(`src\/core\/version\.ts:\d+`, released `([^`]+)`\)/.exec(
        methodology,
      );
    assert(stated !== null, 'METHODOLOGY.md states the version and date its figures come from');
    assert(
      stated?.[1] === VERSION,
      `METHODOLOGY.md describes v${stated?.[1]}, the build is v${VERSION}`,
    );
    assert(
      stated?.[2] === RELEASED,
      `METHODOLOGY.md says released ${stated?.[2]}, RELEASED is ${RELEASED}`,
    );
  }
}

console.log('\n29. Transport — the plain-HTTP twin of an HTTPS target');
{
  // The network half needs a live host, so what is asserted here is the guard logic: which
  // targets the check refuses to reason about at all. Those are the cases where a wrong
  // answer would be a false positive against somebody's site.
  assert(
    (await checkPlainHttp('http://x.test/')) === null,
    'a target already given as http:// is not compared against itself',
  );
  assert(
    (await checkPlainHttp('https://x.test:8443/')) === null,
    'an explicit port has no obvious plain-HTTP twin, so the check declines',
  );
  assert((await checkPlainHttp('not a url')) === null, 'an unparseable target is not a finding');

  // The hop loop against a server we control. This is where a false positive would be born,
  // and it cannot be exercised without owning both ends of the connection.
  const server = createServer((req, res) => {
    const path = req.url ?? '/';
    if (path === '/served') res.writeHead(200).end('<html>hello</html>');
    else if (path === '/gone') res.writeHead(404).end('no');
    else if (path === '/upgrade') res.writeHead(301, { Location: 'https://x.test/' }).end();
    else if (path === '/hop1') res.writeHead(301, { Location: '/hop2' }).end();
    else if (path === '/hop2') res.writeHead(301, { Location: 'https://x.test/' }).end();
    else if (path === '/loop') res.writeHead(302, { Location: '/loop' }).end();
    else res.writeHead(200).end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    assert(
      (await followPlainHttp(`${base}/served`)).kind === 'served',
      'a 200 over plain HTTP is the site being served in the clear',
    );
    assert(
      (await followPlainHttp(`${base}/upgrade`)).kind === 'upgraded',
      'a 301 straight to https is the shape that is correct',
    );
    assert(
      (await followPlainHttp(`${base}/hop1`)).kind === 'upgraded',
      'and so is one that upgrades on a later hop, which is why redirects are followed',
    );
    assert(
      (await followPlainHttp(`${base}/gone`)).kind === 'unavailable',
      'a 4xx over plain HTTP is not the page, so there is nothing to report',
    );
    const looped = await followPlainHttp(`${base}/loop`);
    assert(
      looped.kind === 'served' && looped.status === 0,
      'a redirect that never leaves plain HTTP is reported, not followed forever',
    );
  } finally {
    server.close();
  }

  // Nothing listening on the port is the safest shape a site can have, and reporting it
  // would be exactly backwards.
  const idle = createServer();
  await new Promise<void>((resolve) => idle.listen(0, '127.0.0.1', resolve));
  const idlePort = (idle.address() as AddressInfo).port;
  await new Promise<void>((resolve) => idle.close(() => resolve()));
  assert(
    (await followPlainHttp(`http://127.0.0.1:${idlePort}/`)).kind === 'unavailable',
    'a refused connection is not a finding',
  );
}

console.log('\n30. Website — a vendor-managed robots.txt is not the file in the repo');
{
  const managed = [
    '# BEGIN Cloudflare Managed content',
    'User-agent: GPTBot',
    'Disallow: /',
    'User-agent: ClaudeBot',
    'Disallow: /',
    '# END Cloudflare Managed Content',
  ].join('\n');

  const all = analyzeRobots(managed);
  assert(all.managed?.vendor === 'Cloudflare', 'the Cloudflare markers are recognised');
  assert(all.managed?.covers === 'all', 'a ban written entirely inside the block is "all"');

  const mixed = analyzeRobots(`${managed}\n\nUser-agent: CCBot\nDisallow: /\n`);
  assert(mixed.managed?.covers === 'some', 'a ban split across both places is "some"');

  const byHand = analyzeRobots('User-agent: GPTBot\nDisallow: /\n');
  assert(byHand.managed === null, 'a hand-written robots.txt reports no vendor block');

  // The dangerous false positive: a managed block that bans nobody must not make the report
  // send an owner to a dashboard over a rule they wrote themselves.
  const innocent = analyzeRobots(
    '# BEGIN Cloudflare Managed content\nUser-agent: *\nAllow: /\n# END Cloudflare Managed Content\n\nUser-agent: GPTBot\nDisallow: /\n',
  );
  assert(
    innocent.managed === null,
    'a managed block that carries none of the ban is not blamed for it',
  );

  const finding = checkWeb({
    pages: [parsePage('<html lang="en"><body><h1>x</h1></body></html>', 'https://x.test/')],
    files: goodFiles({ robotsTxt: managed }),
    brokenAssets: [],
    jsBytes: 0,
    consoleErrors: null,
  }).find((f) => f.id === 'web_robots_blocks_ai');
  assert(Boolean(finding), 'the robots finding still fires on a managed block');
  assert(
    /dashboard|Editing the file in the repository changes nothing/i.test(finding?.why ?? ''),
    'the remediation points at the dashboard, not at a line to delete',
  );
  assert(
    !/undone by deleting only the/i.test(finding?.why ?? ''),
    'and it does not also tell them to edit a file that is not being served',
  );
}

console.log('\n31. Website — a check with nothing to measure is not a check that passed');
{
  const onePage = [parsePage('<html><body><h1>x</h1></body></html>', 'https://x.test/')];
  const blind = webChecksNotEvaluated({ pages: onePage, assetsChecked: 0 });
  assert(blind.has('web_duplicate_titles'), 'one page cannot have duplicate titles');
  assert(blind.has('web_missing_alt'), 'a page with no images cannot be missing alt text');
  assert(blind.has('web_broken_assets'), 'zero assets requested is not zero assets broken');

  const twoPages = [
    parsePage('<html><body><img src="a.png" alt="a"></body></html>', 'https://x.test/'),
    parsePage('<html><body>b</body></html>', 'https://x.test/b'),
  ];
  const seeing = webChecksNotEvaluated({ pages: twoPages, assetsChecked: 4 });
  assert(seeing.size === 0, 'a crawl with real input evaluates all three');

  const md = buildReport({
    target: 'https://x.test',
    dateISO: '2026-08-16',
    findings: [],
    rls: null,
    scanned: [covered('test', 'prueba')],
    lang: 'en',
    fingerprint: {
      host: 'x.test',
      platformDomain: null,
      framework: null,
      clientRendered: false,
      signals: [],
      score: 0,
      total: 12,
    },
    notEvaluated: blind,
  }).markdown;
  assert(md.includes('not evaluated'), 'the report marks them not evaluated');
  assert(
    !/Each page has its own <title> \| ✅/.test(md),
    'and never claims the unmeasurable one passed',
  );
  // 19 checks, 3 of them unmeasurable on this crawl: the denominator has to be 16, not 19,
  // or the score borrows credit for work that never happened.
  assert(
    md.includes('16 of 16 checks passed'),
    'the passed-count counts only the checks that could be judged',
  );
}

console.log('\n32. Report language — the same document in Spanish');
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

console.log('\n33. The report claims nothing about who authorized the scan');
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

console.log('\n34. The probe prompt names what it is about to touch');
{
  // A confirmation that says "about to actively probe https://theirsite.com" is a
  // confirmation people click through, because the URL is the one they just typed. The one
  // worth reading names the backend they did not know was there.
  assert(
    firebaseTarget({ databaseURL: 'https://p-default-rtdb.firebaseio.com/' }) ===
      'https://p-default-rtdb.firebaseio.com',
    'the declared database URL wins, without its trailing slash',
  );
  assert(
    firebaseTarget({ projectId: 'p' }).includes('p-default-rtdb'),
    'a bare projectId resolves to the RTDB address the probe will actually request',
  );
  assert(
    firebaseTarget({ storageBucket: 'p.appspot.com' }).includes('p.appspot.com'),
    'a storage-only config names the bucket endpoint',
  );
  assert(firebaseTarget({}).length > 0, 'and an empty config still says something');
}

console.log('\n35. Re-running init raises the pin without disarming the guard');
{
  // Found by running the real CLI, not by a unit test: `upgradeGuardCommand` preserves the
  // flags a user added, and the caller read its result as a boolean and threw the string
  // away — our handlers were dropped and the freshly rendered ones appended. Harmless while
  // only a rare legacy `@latest` hook was ever rewritten. Now every re-run raises the pin, so
  // it meant `--block` came off on the next update: a guard silently demoted from blocking to
  // warning, in a file nobody re-reads.
  const settings = (command: string): string =>
    JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command, timeout: 60, vibeward: 'vibeward v0.3.0' }] },
        ],
      },
    });

  const rendered = {
    hooks: {
      UserPromptSubmit: [
        {
          hooks: [
            {
              type: 'command',
              command: pinnedNpxGuard(),
              timeout: 60,
              vibeward: `vibeward v${VERSION}`,
            },
          ],
        },
      ],
    },
  };

  const blocking = mergeHookSettings(
    settings('npx vibeward@0.3.0 guard --block'),
    structuredClone(rendered),
    pinnedNpxGuard(),
  );
  assert(blocking?.outcome === 'upgraded', 'an older pin is reported as an upgrade');
  assert(
    (blocking?.content ?? '').includes(`${pinnedNpxGuard()} --block`),
    'and --block survives it, so a blocking guard stays blocking',
  );

  const plain = mergeHookSettings(
    settings('npx vibeward@0.3.0 guard'),
    structuredClone(rendered),
    pinnedNpxGuard(),
  );
  assert(
    (plain?.content ?? '').includes(pinnedNpxGuard()) && !(plain?.content ?? '').includes('0.3.0'),
    'a hook with no flags is raised to the current pin',
  );

  // A user's own hook sitting beside ours is not ours to touch, upgrade or otherwise.
  const foreign = JSON.stringify({
    hooks: {
      UserPromptSubmit: [
        { hooks: [{ type: 'command', command: 'npx vibeward@0.3.0 guard' }] },
        { hooks: [{ type: 'command', command: 'my-own-linter' }] },
      ],
    },
  });
  const kept = mergeHookSettings(foreign, structuredClone(rendered), pinnedNpxGuard());
  assert((kept?.content ?? '').includes('my-own-linter'), "somebody else's hook is preserved");

  // Idempotence: the same rendered object is reused across the files of a multi-target
  // install, so appending rather than assigning would stack the flags once per file.
  const shared = structuredClone(rendered);
  const first = mergeHookSettings(
    settings('npx vibeward@0.3.0 guard --block'),
    shared,
    pinnedNpxGuard(),
  );
  const second = mergeHookSettings(
    settings('npx vibeward@0.3.0 guard --block'),
    shared,
    pinnedNpxGuard(),
  );
  assert(
    first?.content === second?.content && !(second?.content ?? '').includes('--block --block'),
    'merging twice with one rendered manifest does not stack the flags',
  );
}

console.log('\n36. The vendored guard copy — a fast hook without a global install');
{
  // Removing the global install left every hook on a pinned npx, measured at 2.06s per
  // prompt against 0.13s for a local file. `init` writes that file itself now, and these are
  // the properties that make it safe to point a per-prompt hook at it.
  const home = mkdtempSync(join(tmpdir(), 'vibeward-home-'));

  const resolved = vendorGuard(home);
  // `bin/vibeward.mjs` is a build artifact, absent in a fresh clone until `build:plugin`
  // runs. Returning null there is the contract, not a failure — so the suite asserts that
  // branch instead of going red on a checkout nobody has built yet. CI builds it first, so
  // the real path below is always the one exercised there.
  if (resolved === null) {
    assert(true, 'no bundle built: vendoring declines, as it must (run npm run build:plugin)');
  } else {
    assert(
      resolved.binary === vendorPath(home),
      'it lands under ~/.vibeward/<version>/, one directory per version',
    );
    assert(
      resolved.command === `node "${vendorPath(home)}" guard`,
      'and the hook runs it directly — no npx, nothing to resolve',
    );
    assert(resolved.timeout === 10, 'with the short timeout a local file earns');
    assert(existsSync(vendorPath(home)), 'the copy is really on disk');

    // Idempotent: re-running init must not depend on the directory being absent.
    assert(vendorGuard(home)?.command === resolved.command, 'vendoring twice is the same answer');

    // A copy that cannot be made must never become a hook. A broken hook fails on every prompt
    // and fails quietly, which is worse than a slow one.
    const blocked = join(mkdtempSync(join(tmpdir(), 'vibeward-ro-')), 'file-not-a-dir');
    writeFileSync(blocked, 'not a directory');
    assert(vendorGuard(blocked) === null, 'a home it cannot write to falls back instead of lying');

    // Raising a vendored hook, which is the whole update path for it.
    const older = `node "${vendorPath(home, '0.3.0')}" guard`;
    assert(
      upgradeGuardCommand(older, resolved.command) === resolved.command,
      'an older vendored copy is raised on re-run',
    );
    assert(
      upgradeGuardCommand(`${older} --block`, resolved.command) === `${resolved.command} --block`,
      'and --block survives, so a blocking guard is never quietly demoted',
    );
    assert(
      upgradeGuardCommand(vendorPath(home, '99.0.0'), resolved.command) === null &&
        upgradeGuardCommand(`node "${vendorPath(home, '99.0.0')}" guard`, resolved.command) ===
          null,
      'a newer vendored copy is never downgraded',
    );
    // The shape is what marks it as ours, not the mere fact of being an absolute path.
    assert(
      upgradeGuardCommand('node "/opt/mine/vibeward.mjs" guard', resolved.command) === null,
      'a path somebody typed themselves is still theirs',
    );
  }
}

console.log('\n37. Secret detection — precision, checked against real deployed apps');
{
  // Every case here came from scanning ten live Lovable/Supabase sites. All three were
  // wrong in the direction that costs the most: noise on the exact stack this tool exists
  // to audit, which is how a security scanner gets uninstalled.
  const anonJwt = fakeJwt('anon');
  const serviceJwt = fakeJwt('service_role');
  const realToken = 'a852d372df4711967c81aa1c3b5629dfa12af8693eb67cd1';

  // (a) The Supabase anon key is public by design and travels as a bearer token. Two of
  //     eight real sites shipped exactly this, and it was reported as a high finding.
  const anon = scanText(`fetch("/x",{headers:{Authorization:"Bearer ${anonJwt}"}})`, 'bundle.js');
  assert(
    !anon.some((f) => f.id === 'hardcoded_bearer'),
    'an anon JWT behind Bearer is not a leaked token — it is the documented design',
  );
  assert(
    scanText(
      `const k="sb_publishable_${'a'.repeat(30)}";fetch("/x",{headers:{Authorization:"Bearer "+k}})`,
      'b.js',
    ).every((f) => f.id !== 'hardcoded_bearer'),
    'and neither is an sb_publishable_ key',
  );
  // The one that really is dangerous still fires, through its own rule.
  assert(
    scanText(`const k="${serviceJwt}"`, 'b.js').some((f) => f.id === 'supabase_service_role'),
    'service_role is untouched by that exemption',
  );

  // (b) In a minified bundle one identifier holds a dozen unrelated strings. Taking each
  //     assignment on sight produced `Authorization: Bearer i18n…` from a translation blob.
  const ambiguous = `var B="i18nStrings9f3a7c2e5b1d8";var B="${realToken}";fetch("/x",{headers:{Authorization:"Bearer ".concat(B)}})`;
  assert(
    !scanText(ambiguous, 'b.js').some((f) => f.id === 'hardcoded_bearer'),
    'two candidate literals for one identifier is unknowable, so nothing is claimed',
  );
  // The one that survived the ambiguity fix and had to be killed at the root: a namespaced
  // library string is not a credential, and the charset only allows dots so that JWTs fit.
  assert(
    !scanText(
      'var q="i18next.translation.store.0123456789abcdef.boo";fetch("/x",{headers:{Authorization:"Bearer ".concat(q)}})',
      'b.js',
    ).some((f) => f.id === 'hardcoded_bearer'),
    'a dotted namespace string is not a token, however long it is',
  );
  const unambiguous = `var B="${realToken}";fetch("/x",{headers:{Authorization:"Bearer ".concat(B)}})`;
  assert(
    scanText(unambiguous, 'b.js').some((f) => f.id === 'hardcoded_bearer'),
    'and the single-assignment case it was written for still fires',
  );

  // Same reasoning one rule over: `apikey: "<anon key>"` is how every Supabase client is
  // configured. Asking for a review of a value this can prove is public was noise twice per
  // app on the exact stack the tool targets.
  assert(
    !scanText(`{apikey:"${anonJwt}"}`, 'b.js').some((f) => f.id === 'generic_secret_assign'),
    'a provably public key is not a suspicious assignment',
  );
  assert(
    scanText(`{apikey:"sk_live_${'F4keKey9'.repeat(4)}"}`, 'b.js').length > 0,
    'and a real secret in the same position still is',
  );

  // (c) A test-mode Stripe key cannot move money, and was announced in the words of one
  //     that can — on a site that shipped both, side by side.
  const live = scanText(`const k="sk_live_${'F4keKey9'.repeat(4)}"`, 'b.js');
  const test = scanText(`const k="sk_test_${'F4keKey9'.repeat(4)}"`, 'b.js');
  assert(
    live.some((f) => f.id === 'stripe_secret' && f.severity === 'critical'),
    'a live key is critical',
  );
  assert(
    test.some((f) => f.id === 'stripe_test_secret' && f.severity === 'medium'),
    'a test key is its own finding at its own severity',
  );
  assert(
    !test.some((f) => /drain money/.test(f.why)),
    'and is never described as able to drain money, because it cannot',
  );
}

console.log('\n38. File uploads — a type check the sender writes is not a check');
{
  // Every one of these trusts the extension, the `accept` attribute or the declared MIME type,
  // and nothing else. One per stack, because the hole looks different in each.
  const TRUSTS_THE_NAME: [name: string, path: string, src: string][] = [
    [
      'multer fileFilter on mimetype',
      'routes/upload.js',
      "const upload = multer({ fileFilter: (req, file, cb) => {\n  if (['image/png','image/jpeg'].includes(file.mimetype)) cb(null, true);\n}});",
    ],
    [
      'multer, extension read on one line and compared on the next',
      'routes/upload.js',
      "const multer = require('multer');\nconst ext = path.extname(file.originalname).toLowerCase();\nif (ext !== '.png') return cb(new Error('bad'));",
    ],
    [
      'Next.js route handler on File.type',
      'app/api/upload/route.ts',
      "export async function POST(req) {\n  const data = await req.formData();\n  const file = data.get('file') as File;\n  if (!file.type.startsWith('image/')) return new Response('no', { status: 400 });\n}",
    ],
    [
      'browser-direct Supabase upload guarded only by accept',
      'src/components/Avatar.tsx',
      '<input type="file" accept="image/*" onChange={(e) => supabase.storage.from(\'avatars\').upload(p, e.target.files[0])} />',
    ],
    [
      'Firebase uploadBytes guarded by files[0].type',
      'src/Upload.tsx',
      "if (!e.target.files[0].type.startsWith('image/')) return;\nawait uploadBytes(ref, e.target.files[0]);",
    ],
    [
      'an extension regex on originalname',
      'server/upload.ts',
      "app.post('/u', upload.single('f'), (req, res) => { if (!/\\.(jpe?g|png)$/i.test(req.file.originalname)) return res.sendStatus(400); });",
    ],
    [
      "Flask's documented ALLOWED_EXTENSIONS pattern",
      'app.py',
      "f = request.files['file']\nif f.filename.rsplit('.', 1)[1].lower() in ALLOWED_EXTENSIONS:\n    f.save(p)",
    ],
    [
      'FastAPI UploadFile.content_type',
      'main.py',
      'async def up(file: UploadFile):\n    if file.content_type not in ("image/png", "image/jpeg"):\n        raise HTTPException(400)',
    ],
    [
      "PHP $_FILES['type']",
      'upload.php',
      "if ($_FILES['f']['type'] == 'image/png') { move_uploaded_file($_FILES['f']['tmp_name'], $dst); }",
    ],
    [
      'Go part header Content-Type',
      'upload.go',
      'file, header, _ := r.FormFile("f")\nif header.Header.Get("Content-Type") != "image/png" { return }',
    ],
  ];
  for (const [name, path, src] of TRUSTS_THE_NAME) {
    const f = checkUploadValidation(path, src);
    assert(
      (f?.id ?? '').startsWith('upload_type_by_name_') && f?.cwe === 'CWE-434',
      `flags: ${name}`,
    );
  }

  const f = checkUploadValidation('app/api/upload/route.ts', TRUSTS_THE_NAME[2]![2]);
  assert(f?.source === 'app/api/upload/route.ts:4', 'points at the line that makes the check');
  assert(
    Boolean(f?.evidence?.includes("file.type.startsWith('image/')")),
    'and quotes it as evidence',
  );

  // The false-positive corpus. Each one is a correct handler, or not an upload check at all.
  const CORRECT: [name: string, path: string, src: string][] = [
    [
      'file-type reads the bytes after the MIME check',
      'routes/upload.js',
      "import { fileTypeFromBuffer } from 'file-type';\nconst multer = require('multer');\nif (!ALLOWED.includes(file.mimetype)) return;\nconst t = await fileTypeFromBuffer(buf);",
    ],
    [
      'a hand-rolled PNG signature check',
      'app/api/upload/route.ts',
      "const data = await req.formData();\nconst file = data.get('f') as File;\nif (file.type !== 'image/png') return;\nconst b = new Uint8Array(await file.arrayBuffer());\nconst isPng = b[0] === 0x89 && b[1] === 0x50;",
    ],
    [
      'sharp decodes the image, which fails on anything that is not one',
      'routes/upload.js',
      "const multer = require('multer');\nif (file.mimetype !== 'image/png') return;\nawait sharp(file.buffer).resize(200).toBuffer();",
    ],
    [
      'PHP finfo',
      'upload.php',
      "$fi = new finfo(FILEINFO_MIME_TYPE);\nif ($_FILES['f']['type'] == 'image/png') move_uploaded_file($a, $b);",
    ],
    [
      'Go http.DetectContentType',
      'upload.go',
      'file, header, _ := r.FormFile("f")\nif header.Header.Get("Content-Type") != "image/png" { return }\nct := http.DetectContentType(buf)',
    ],
    [
      'python-magic',
      'app.py',
      "import magic\nf = request.files['file']\nif f.mimetype not in ALLOWED: abort(400)",
    ],
    [
      'the extension read only to NAME the stored file',
      'routes/upload.js',
      "const multer = require('multer');\nconst storage = multer.diskStorage({ filename: (req, file, cb) => cb(null, uuid() + path.extname(file.originalname)) });",
    ],
    [
      'the declared type passed through, not compared',
      'src/lib/upload.ts',
      "await supabase.storage.from('docs').upload(path, file, { contentType: file.type });",
    ],
    [
      'a reducer comparing action.type next to req.files',
      'src/store.ts',
      "if (action.type === 'upload/start') return { ...s };\nconst files = req.files;",
    ],
    [
      'a login form comparing profile.type',
      'app/api/login/route.ts',
      "const data = await req.formData();\nif (userProfile.type === 'admin') redirect('/admin');",
    ],
    [
      'an extension check with no upload anywhere',
      'src/util.ts',
      "if (path.extname(p) === '.md') render(p);",
    ],
  ];
  for (const [name, path, src] of CORRECT) {
    assert(checkUploadValidation(path, src) === null, `silent: ${name}`);
  }

  // The guard sees the same thing before the file exists, and says what to do instead of
  // falling through to the generic "rotate the key" advice.
  const risks = scanWriteMoment({
    filePath: 'app/api/upload/route.ts',
    content: TRUSTS_THE_NAME[2]![2],
  });
  const risk = risks.find((r) => r.id.startsWith('upload_type_by_name_'));
  assert(Boolean(risk), 'guard: a pending write of the handler is caught at the action moment');
  assert(
    Boolean(risk && /magic bytes|first bytes/.test(risk.instead) && !/rotate/i.test(risk.instead)),
    'guard: and the advice is about the content check, not about rotating a key',
  );
  assert(
    scanWriteMoment({ filePath: 'test/upload.test.ts', content: TRUSTS_THE_NAME[2]![2] }).length ===
      0,
    'guard: a test fixture is left alone',
  );

  // Coverage: the folder scan says it looked; the URL scan can only ever say it could not.
  const cov = folderCoverage({
    dir: '.',
    filesScanned: 3,
    migrations: 0,
    supabaseContext: false,
    supabaseExport: false,
  });
  assert(
    cov.find((e) => e.id === 'upload_validation')?.status === 'checked',
    'a folder scan reports upload validation as checked',
  );
  assert(
    hasFileInput('jsx("input",{type:"file",accept:"image/*"})'),
    'a compiled JSX file input is seen',
  );
  assert(hasFileInput('<input name="a" type=file>'), 'an HTML file input is seen');
  assert(!hasFileInput('<input type="text"> {type:"files"}'), 'other inputs are not');
}

console.log(
  '\n39. Migrations — SQL its caller writes, metadata its user writes, views that skip RLS',
);
{
  const run = (sql: string, supabaseContext = true) =>
    analyzeMigrations([{ path: 'supabase/migrations/0042.sql', content: sql }], {
      supabaseContext,
    });
  const ids = (sql: string, ctx = true) => run(sql, ctx).map((f) => f.id);
  const fn = (args: string, body: string, attrs = 'language plpgsql security definer') =>
    `create or replace function public.f(${args}) returns void ${attrs} as $$\nbegin\n${body}\nend;\n$$;`;

  // ── Dynamic SQL: each of these hands the caller a piece of the statement.
  const RISKY_DYNAMIC: [string, string][] = [
    [fn('query text', 'execute query;'), 'the whole statement is the argument (exec_sql)'],
    [
      fn('term text', "return query execute 'select * from docs where t = ''' || term || '''';"),
      'concatenated into the statement',
    ],
    [
      fn('tbl text, id text', "execute format('select * from %s where id = %L', tbl, id);"),
      'bound to %s in format()',
    ],
    [
      fn('id text, tbl text', "execute format('select * from %2$s where id = %1$L', id, tbl);"),
      'bound to %2$s by explicit position',
    ],
    [
      fn(
        'tag text',
        "declare q text;\nbegin\nq := 'delete from logs where tag = ' || tag;\nexecute q;",
      ),
      'built in a variable, then executed',
    ],
    [fn('text', 'execute $1;'), 'an unnamed parameter, referenced as $1'],
    [
      fn('tbl text', 'execute format($q$select * from %s$q$, tbl);'),
      'bound to %s in a dollar-quoted template',
    ],
    [fn('sql_text varchar(2000)', "execute concat('select ', sql_text);"), 'wrapped in concat()'],
  ];
  for (const [sql, why] of RISKY_DYNAMIC) {
    assert(ids(sql).includes('dynamic_sql_f'), `dynamic SQL flagged: ${why}`);
  }

  // ── The same shapes written safely. A detector that has never been shown these has not
  // been tested: every one is how the Postgres docs say to do it.
  const BENIGN_DYNAMIC: [string, string][] = [
    [
      fn('tbl text, id text', "execute format('select * from %I where id = %L', tbl, id);"),
      'format() with %I and %L',
    ],
    [
      fn('uid text', "execute 'select * from profiles where id = $1' into r using uid;"),
      'the value passed with USING',
    ],
    [
      fn('tbl text', "execute 'select count(*) from ' || quote_ident(tbl);"),
      'quote_ident() around the name',
    ],
    [
      fn('label text', "execute 'refresh materialized view stats';"),
      'a constant statement, the argument unused',
    ],
    [
      fn('query text', "select * from docs where body ilike '%' || query || '%';", 'language sql'),
      'a SQL-language function, which cannot run dynamic SQL',
    ],
    [
      fn('term text', 'return query select * from docs where t = term;', 'language plpgsql'),
      'static SQL with a variable, which Postgres binds as a parameter',
    ],
    [
      'create trigger on_signup after insert on auth.users for each row execute function public.handle_new_user();',
      'EXECUTE FUNCTION in a trigger',
    ],
    [fn('n integer', "execute 'select ' || n;"), 'a non-text argument cannot carry a statement'],
    [
      fn('query text', '-- execute query; was the old version\nperform 1;'),
      'EXECUTE inside a comment',
    ],
    [
      fn('tbl text', 'execute format($q$select * from %I where t = %L$q$, tbl, tbl);'),
      'a dollar-quoted template read spec by spec, as Supabase’s own examples write them',
    ],
    [
      'create or replace procedure app.make_partition(day text) language plpgsql as $$\nbegin\nexecute format($i$create table if not exists app."p_%1$s" (like app.p)$i$, day);\nend;\n$$;',
      'a PROCEDURE, which PostgREST never serves',
    ],
  ];
  for (const [sql, why] of BENIGN_DYNAMIC) {
    assert(!ids(sql).some((i) => i.startsWith('dynamic_sql_')), `not dynamic SQL: ${why}`);
  }

  // Who can call it decides how bad it is — read from the same migrations.
  const definer = run(fn('query text', 'execute query;'));
  assert(
    definer.find((f) => f.id === 'dynamic_sql_f')?.severity === 'critical',
    'SECURITY DEFINER callable by anon is critical',
  );
  const invoker = run(fn('query text', 'execute query;', 'language plpgsql'));
  assert(
    invoker.find((f) => f.id === 'dynamic_sql_f')?.severity === 'high',
    'SECURITY INVOKER is high: RLS still applies, the statement does not',
  );
  const revoked = run(
    `${fn('query text', 'execute query;')}\nrevoke execute on function public.f(text) from public, anon, authenticated;`,
  );
  assert(
    revoked.find((f) => f.id === 'dynamic_sql_f')?.severity === 'medium',
    'EXECUTE revoked from anon and authenticated drops it to medium',
  );
  const anonOnly = run(
    `${fn('query text', 'execute query;')}\nrevoke execute on function public.f(text) from anon;`,
  );
  assert(
    anonOnly.find((f) => f.id === 'dynamic_sql_f')?.severity === 'high',
    'revoked from anon only: every signed-in user can still call it',
  );
  const evidence = definer.find((f) => f.id === 'dynamic_sql_f');
  assert(
    evidence?.source === 'supabase/migrations/0042.sql:3' &&
      (evidence.evidence ?? '').startsWith('EXECUTE query') &&
      Boolean(evidence.es?.label),
    'points at the EXECUTE line, quotes it, and carries Spanish',
  );

  // ── Policies keyed on what the user can write about themselves.
  const RISKY_POLICY: [string, string][] = [
    [
      "create policy \"admins read all\" on public.orders for select using ((auth.jwt() -> 'user_metadata' ->> 'role') = 'admin');",
      'a role in user_metadata',
    ],
    [
      "alter policy tenant_rows on docs using (auth.jwt()->'user_metadata'->>'tenant_id' = tenant_id::text);",
      'a tenant in user_metadata, in ALTER POLICY',
    ],
    [
      "create policy staff on public.tickets for update using (exists (select 1 from auth.users u where u.id = auth.uid() and u.raw_user_meta_data->>'role' = 'staff'));",
      'raw_user_meta_data read from auth.users',
    ],
  ];
  for (const [sql, why] of RISKY_POLICY) {
    assert(
      ids(sql).some((i) => i.startsWith('rls_user_metadata_')),
      `user_metadata policy flagged: ${why}`,
    );
  }
  const BENIGN_POLICY: [string, string][] = [
    [
      "create policy admins on public.orders for select using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');",
      'app_metadata, which only the server writes',
    ],
    [
      "create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as $$\nbegin\ninsert into public.profiles (id, full_name) values (new.id, new.raw_user_meta_data->>'full_name');\nreturn new;\nend;\n$$;",
      'the signup trigger copying a display name — the most common use, and not a policy',
    ],
    [
      '-- never key a policy on user_metadata\ncreate policy own on public.notes for select using (auth.uid() = user_id);',
      'a comment that warns against it',
    ],
  ];
  for (const [sql, why] of BENIGN_POLICY) {
    assert(
      !ids(sql).some((i) => i.startsWith('rls_user_metadata_')),
      `not a user_metadata policy: ${why}`,
    );
  }
  const policy = run(RISKY_POLICY[0]![0]).find((f) => f.id === 'rls_user_metadata_orders');
  assert(
    policy?.severity === 'high' &&
      (policy.evidence ?? '').includes('user_metadata') &&
      Boolean(policy.es?.impact),
    'names the table, quotes the user_metadata part, carries Spanish',
  );

  // ── Views.
  assert(
    ids('create or replace view leaderboard as select * from scores;').includes(
      'view_bypasses_rls_leaderboard',
    ),
    'a view in public without security_invoker is flagged',
  );
  assert(
    ids('create view public.user_emails as select id, email from auth.users;').includes(
      'view_exposes_auth_users_user_emails',
    ),
    'a view over auth.users is flagged on its own',
  );
  assert(
    run('create view public.user_emails as select id, email from auth.users;', false).find(
      (f) => f.id === 'view_exposes_auth_users_user_emails',
    )?.severity === 'critical',
    'auth.users needs no other evidence of Supabase, and is critical',
  );
  const BENIGN_VIEW: [string, string][] = [
    [
      'create view public.my_orders with (security_invoker = true) as select * from orders;',
      'security_invoker = true',
    ],
    ['create view public.my_orders with (security_invoker) as select 1;', 'bare security_invoker'],
    ['create view private.stats as select count(*) from orders;', 'outside the exposed schema'],
    ['create temp view scratch as select 1;', 'a temporary view'],
    [
      'create view public.board as select * from scores;\nalter view public.board set (security_invoker = on);',
      'fixed later with ALTER VIEW',
    ],
    ['create materialized view public.daily as select 1;', 'a materialized view is another rule'],
  ];
  for (const [sql, why] of BENIGN_VIEW) {
    assert(!ids(sql).some((i) => i.startsWith('view_')), `view not flagged: ${why}`);
  }
  assert(
    !ids('create view report as select * from orders;', false).some((i) => i.startsWith('view_')),
    'a plain view in a project with no sign of the RLS model is not an accusation',
  );

  // The guard sees the same thing the moment the agent writes it.
  const written = scanWriteMoment({
    filePath: 'supabase/migrations/20261120_exec.sql',
    content: fn('query text', 'execute query;'),
  });
  assert(
    written.some((r) => r.id === 'dynamic_sql_f' && /USING/.test(r.instead)),
    'guard: an exec_sql helper is caught as it is written, with its own advice',
  );
  const inline = scanWriteMoment({
    filePath: 'scripts/setup.ts',
    content: `await sql\`${RISKY_POLICY[0]![0]}\``,
  });
  assert(
    inline.some((r) => r.id === 'rls_user_metadata_orders'),
    'guard: a policy inside another kind of file is still read',
  );
}

console.log('\n40. Open policies — what USING (true) lets through decides how bad it is');
{
  const open = (sql: string) =>
    analyzeMigrations([{ path: 'supabase/migrations/0007.sql', content: sql }]).filter(
      (f) => f.id === 'permissive_policy',
    );
  const severityOf = (sql: string) => open(sql).map((f) => f.severity);

  // Public reads: how Supabase's own examples publish content. Reported, never critical — a
  // blog must not fail a build. All four shapes appear in supabase/supabase's examples.
  const READS: [string, string][] = [
    [
      'create policy "Public profiles are viewable by everyone." on public.profiles for select using (true);',
      'the Supabase quickstart policy',
    ],
    [
      'create policy "read" on "public"."page" as permissive for select to anon, authenticated using (true);',
      'anon and authenticated, quoted schema',
    ],
    [
      'create policy "allow anybody to select all meetups" on public.meetups\n  as permissive\n  for select\n  using (true);',
      'over several lines, with "to" inside its name',
    ],
    ['create policy r on docs for select using ((true));', 'doubly parenthesised'],
  ];
  for (const [sql, why] of READS) {
    assert(
      JSON.stringify(severityOf(sql)) === '["medium"]',
      `public read is medium, not critical: ${why}`,
    );
  }
  const named = open(READS[2]![0])[0];
  assert(
    named?.label ===
      'Policy `allow anybody to select all meetups` lets anyone read every row of `meetups`' &&
      named.source === 'supabase/migrations/0007.sql:1' &&
      Boolean(named.es?.label),
    'names the policy and the table, says who and what, carries Spanish',
  );
  assert(
    open('create policy r on notes for select to authenticated using (true);')[0]?.label.includes(
      'any signed-in user',
    ) === true,
    'authenticated only reads as "any signed-in user"',
  );

  // Writes: every row rewritable by whoever the policy names. Critical, as before.
  const WRITES: [string, string][] = [
    ['create policy w on public.orders for update using (true);', 'UPDATE'],
    ['create policy d on public.orders for delete to anon using (true);', 'DELETE for anon'],
    ['create policy a on public.orders using (true);', 'no FOR, which Postgres reads as ALL'],
    [
      'create policy a on public.orders for all to authenticated using (true) with check (true);',
      'ALL for any signed-in user',
    ],
  ];
  for (const [sql, why] of WRITES) {
    assert(JSON.stringify(severityOf(sql)) === '["critical"]', `open write is critical: ${why}`);
  }

  // Nothing to report.
  const QUIET: [string, string][] = [
    [
      'create policy "allow auth admin to read user roles" on public.user_roles as permissive for select to supabase_auth_admin using (true);',
      'an internal role no visitor holds',
    ],
    ['create policy svc on public.jobs for all to service_role using (true);', 'service_role'],
    [
      'create policy narrow on public.orders as restrictive for select using (true);',
      'RESTRICTIVE, which only narrows the others',
    ],
    [
      'create policy own on public.notes for select using (auth.uid() = user_id);',
      'an owner condition',
    ],
    [
      'create policy contact on public.messages for insert to anon with check (true);',
      'an open INSERT: a contact form, not a leak',
    ],
    [
      '-- create policy old on public.orders for update using (true);\nselect 1;',
      'a policy in a comment',
    ],
  ];
  for (const [sql, why] of QUIET) {
    assert(open(sql).length === 0, `not an open policy: ${why}`);
  }

  // The old pattern searched 240 characters past one policy into the next and reported the
  // first one's line. Each policy now ends at its own semicolon.
  const pair = open(
    'create policy own on public.notes for select using (auth.uid() = user_id);\ncreate policy w on public.notes for update using (true);',
  );
  assert(
    pair.length === 1 && pair[0]!.source === 'supabase/migrations/0007.sql:2',
    'an owner-scoped policy is not blamed for the open one after it',
  );

  // The live-database export says the same thing, from pg_policies.
  const exported = (permissive_policies: unknown[]) =>
    analyzeSupabaseExport({ vibeward_audit: { permissive_policies } }).filter(
      (f) => f.id === 'permissive_policy',
    );
  assert(
    exported([{ table: 'posts', policy: 'read', cmd: 'SELECT', roles: ['public'] }])[0]
      ?.severity === 'medium',
    'export: a public SELECT is medium',
  );
  assert(
    exported([{ table: 'orders', policy: 'w', cmd: 'UPDATE', roles: ['authenticated'] }])[0]
      ?.severity === 'critical',
    'export: an open UPDATE is critical',
  );
  assert(
    exported([{ table: 'jobs', policy: 'svc', cmd: 'ALL', roles: ['service_role'] }]).length === 0,
    'export: an internal role is not reported',
  );
  assert(
    exported([{ table: 'orders', policy: 'open' }])[0]?.severity === 'critical',
    'export from the older query, with no command: read as the worst case it claimed',
  );
  assert(
    SUPABASE_AUDIT_SQL.includes("cmd <> 'INSERT'") &&
      SUPABASE_AUDIT_SQL.includes("permissive = 'PERMISSIVE'"),
    'the export query no longer reads every INSERT policy as open',
  );

  // The guard's advice follows the severity.
  const readAdvice = scanWriteMoment({
    filePath: 'supabase/migrations/0007.sql',
    content: READS[0]![0],
  }).find((r) => r.id === 'permissive_policy');
  assert(
    /meant to be public/.test(readAdvice?.instead ?? ''),
    'guard: a public read is told when it is fine, not told to rewrite it',
  );
}

console.log('\n41. Pending — what vibeward hands on, the same way every run');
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

console.log('\n42. Cookies, mixed content and the Lovable Trust center');
{
  const cookies = (list: string[], url = 'https://app.test/') => {
    const h = new Headers();
    for (const c of list) h.append('set-cookie', c);
    return checkCookies(h, url);
  };
  const ids = (fs: Finding[]) =>
    fs
      .map((f) => f.id)
      .sort()
      .join(',');
  assert(
    ids(cookies(['session_id=a; Path=/'])) ===
      'cookie_session_not_secure,cookie_session_script_readable',
    'a session cookie with neither flag: both findings',
  );
  assert(
    cookies(['session_id=a; Secure; HttpOnly; SameSite=Lax']).length === 0,
    'a session cookie with both: clean',
  );
  assert(
    cookies(['_ga=GA1.2.3; Path=/', 'theme=dark']).length === 0,
    'analytics and preference cookies are not judged',
  );
  assert(
    ids(cookies(['sb-abcd-auth-token=x; Path=/'])) === 'cookie_session_not_secure',
    "Supabase's SSR cookie is readable by design: only Secure is asked of it",
  );
  assert(
    ids(cookies(['connect.sid=s; HttpOnly'], 'http://app.test/')) === '',
    'on a plain-http page Secure cannot be asked for (the transport finding covers it)',
  );
  assert(
    cookies(['session=a; HttpOnly'])[0]?.label.includes('`session`') === true,
    'the label names the cookie',
  );

  const mixed = (html: string, url = 'https://app.test/') => checkMixedContent(html, url);
  assert(
    mixed('<script src="http://cdn.test/a.js"></script>')[0]?.id === 'mixed_content_active',
    'a script over http',
  );
  assert(
    mixed('<link rel="stylesheet" href="http://cdn.test/a.css">').length === 1,
    'a stylesheet over http',
  );
  assert(
    mixed('<link rel="canonical" href="http://app.test/">').length === 0,
    'not mixed: a canonical link loads nothing',
  );
  assert(
    mixed('<img src="http://cdn.test/a.png">').length === 0,
    'not reported: an image runs no code',
  );
  assert(
    mixed('<script data-src="http://x.test/a.js" src="/a.js"></script>').length === 0,
    'not mixed: data-src is not src',
  );
  assert(
    mixed('<script src="http://localhost:5173/@vite/client"></script>').length === 0,
    'not mixed: a loopback leftover fails on its own',
  );
  assert(
    mixed('<!-- <script src="http://cdn.test/a.js"></script> -->').length === 0,
    'not mixed: a comment',
  );
  assert(
    mixed('<script src="http://cdn.test/a.js"></script>', 'http://app.test/').length === 0,
    'an http:// page is not mixed content, it is the transport finding',
  );
  const login = mixed(
    '<form action="http://app.test/login"><input type="password" name="p"></form>',
  );
  assert(
    login[0]?.id === 'insecure_form_action' && login[0].severity === 'high',
    'a login form posting over http is high',
  );
  assert(
    mixed('<form action="http://app.test/s"><input name="q"></form>')[0]?.severity === 'medium',
    'any other form posting over http is medium',
  );
  assert(
    mixed('<form action="/login"><input type="password"></form>').length === 0,
    'a relative action is fine',
  );

  // The Trust center, in the shape Lovable served in November 2026.
  const doc = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      version: 2,
      verification: { platform_generated: true, signed: false },
      claims: {
        controls: [
          'https_redirect',
          'hsts',
          'content_type_options',
          'mixed_content',
          'dependency_vulns',
        ].map((id) => ({ id, assurance_class: 'probed', subject_type: 'deployment' })),
        checked_at: '2026-11-20T17:16:38Z',
        expires_at: '2026-11-21T17:16:38Z',
      },
      ...extra,
    });
  const at = Date.parse('2026-11-20T20:00:00Z');
  const tc = parseTrustCenter(doc(), 'https://app.lovable.app', at);
  assert(
    tc?.controls.length === 5 && tc.pageUrl === 'https://app.lovable.app/.well-known/trust.html',
    'the published checks are read, and the page for people is linked',
  );
  assert(tc?.expired === false, 'not expired before expires_at');
  assert(
    parseTrustCenter(doc(), 'https://a.test', Date.parse('2026-11-22T00:00:00Z'))?.expired === true,
    'expired after it',
  );
  assert(
    parseTrustCenter(doc({ verification: { platform_generated: false } }), 'https://a.test') ===
      null,
    "a document the app wrote itself is not Lovable's",
  );
  assert(
    parseTrustCenter('<html>not json</html>', 'https://a.test') === null,
    'an HTML 404 page is not one',
  );
  assert(
    parseTrustCenter('{"version":2}', 'https://a.test') === null,
    'neither is JSON without controls',
  );

  const quiet = contrastTrustCenter(tc!, [], null);
  assert(
    quiet.length === 1 && quiet[0]!.en.includes('not who can read its data'),
    'no contradiction: said, along with what the checks do not cover',
  );
  const hsts: Finding = {
    id: 'missing_header_strict-transport-security',
    label: 'x',
    severity: 'low',
    why: '',
  };
  assert(
    contrastTrustCenter(tc!, [hsts], null).some((l) => l.en.includes('HSTS as passing')),
    'a published check this scan contradicts is named',
  );
  const rls = { exposedCount: 2 } as unknown as Parameters<typeof contrastTrustCenter>[2];
  assert(
    contrastTrustCenter(tc!, [], rls).some((l) => l.en.includes('no claim about the database')),
    'readable tables with no database claim: an omitted check is no claim',
  );
  const withDb = { ...tc!, controls: [...tc!.controls, 'rls_enabled'] };
  assert(
    contrastTrustCenter(withDb, [], rls).some((l) =>
      l.en.includes('always true passes that check'),
    ),
    'readable tables despite a database claim: RLS on is not nobody reading',
  );
  const stale = { ...tc!, expired: true };
  assert(
    contrastTrustCenter(stale, [], null)[0]!.en.includes('stale'),
    'an expired document is called stale, not failed',
  );
}

console.log('\n43. Supabase from outside — who can sign up, and which functions anyone can call');
{
  // The shape Supabase Auth's source declares for GET /settings.
  const settings = (over: Record<string, unknown> = {}, external: Record<string, unknown> = {}) =>
    JSON.stringify({
      external: { anonymous_users: false, email: true, phone: false, google: true, ...external },
      disable_signup: false,
      mailer_autoconfirm: false,
      phone_autoconfirm: false,
      sms_provider: '',
      saml_enabled: false,
      ...over,
    });
  const P = 'https://abc.supabase.co';
  const ids = (body: string) =>
    authSettingsFindings(parseAuthSettings(body)!, P)
      .map((f) => f.id)
      .join(',');
  assert(
    ids(settings()) === '',
    'the default — open sign-up with email confirmation — is not a finding',
  );
  assert(
    ids(settings({}, { anonymous_users: true })) === 'supabase_anonymous_signins',
    'anonymous sign-ins: anyone becomes authenticated',
  );
  assert(
    ids(settings({ mailer_autoconfirm: true })) === 'supabase_signup_autoconfirm',
    'unverified email sign-ups',
  );
  assert(
    ids(settings({ phone_autoconfirm: true })) === '',
    'phone auto-confirm with phone sign-up off is nothing',
  );
  assert(
    ids(settings({ phone_autoconfirm: true }, { phone: true })) === 'supabase_signup_autoconfirm',
    'phone auto-confirm with phone sign-up on is the same finding',
  );
  assert(
    ids(settings({ disable_signup: true, mailer_autoconfirm: true }, { anonymous_users: true })) ===
      '',
    'sign-ups closed: neither applies',
  );
  const anon = authSettingsFindings(
    parseAuthSettings(settings({}, { anonymous_users: true }))!,
    P,
  )[0]!;
  assert(
    anon.severity === 'medium' && anon.why.includes('is_anonymous') && !!anon.es?.why,
    'the advice names the is_anonymous claim, in both languages',
  );
  assert(
    parseAuthSettings('{"message":"Invalid API key"}') === null,
    'an error body is not read as settings',
  );
  assert(parseAuthSettings('<html></html>') === null, 'nor is HTML');

  const openapi = JSON.stringify({
    definitions: { notes: {}, profiles: {} },
    paths: {
      '/': {},
      '/notes': {},
      '/rpc/exec_sql': {},
      '/rpc/get_feed': {},
      '/rpc/execute_sql': {},
    },
  });
  assert(
    parseOpenApiRpcs(openapi).join(',') === 'exec_sql,execute_sql,get_feed',
    'the callable functions are listed',
  );
  assert(
    parseOpenApiRpcs('not json').length === 0,
    'and nothing from a body that is not the document',
  );
  const rpcs = rpcFindings(parseOpenApiRpcs(openapi), P);
  assert(
    rpcs.map((f) => f.id).join(',') === 'rpc_runs_sql_exec_sql,rpc_runs_sql_execute_sql',
    'only the ones named like they run SQL are findings',
  );
  assert(
    rpcs[0]!.severity === 'high' &&
      rpcs[0]!.why.includes('revoke execute on function public.exec_sql'),
    'high, and the fix is the exact revoke',
  );
  for (const benign of [
    'get_sql_report',
    'query_posts',
    'search',
    'execute_payment',
    'sqlite_version',
  ]) {
    assert(rpcFindings([benign], P).length === 0, `not named like it runs SQL: ${benign}`);
  }

  const pending = buildPending({ scanned: [], rpcs: ['get_feed', 'exec_sql'] });
  assert(
    pending[0]?.id === 'review_public_rpcs' &&
      pending[0].files.join() === 'rpc/get_feed,rpc/exec_sql'.split(',').sort().join(),
    'every callable function becomes one review item',
  );
}

console.log('\n44. What inflated a real report — one key four times, a public key called a leak');
{
  // Built at runtime so no key-shaped literal sits in the repository.
  const key = ['AIza', 'Sy', 'Fake'.repeat(8), 'Q'].join('');
  const firebaseConfig = `const c={apiKey:"${key}",authDomain:"demo-app.firebaseapp.com",projectId:"demo-app",messagingSenderId:"123456789",appId:"1:123456789:web:abc123"}`;
  const ids = (fs: Finding[]) => fs.map((f) => f.id).join(',');

  const fb = scanText(firebaseConfig, 'https://app.test/_next/static/chunks/login.js');
  assert(
    ids(fb) === 'firebase_web_api_key',
    'a Firebase web config: one finding, not a Google key plus a generic one',
  );
  assert(fb[0]?.severity === 'low', 'low: the key is public by design');
  assert(
    /do not rotate/i.test(fb[0]?.why ?? '') && /referrer/i.test(fb[0]?.why ?? ''),
    'it says to restrict the key, not to rotate it',
  );
  assert(
    !/call the provider as you/.test(fb[0]?.exploit ?? ''),
    'and drops the "anyone can call as you" preamble',
  );
  assert(!!fb[0]?.es?.why?.includes('No la rotes'), 'in Spanish too');
  const guardAdvice = scanWriteMoment({
    filePath: 'src/lib/firebase.ts',
    content: firebaseConfig,
  })[0];
  assert(
    guardAdvice?.id === 'firebase_web_api_key' &&
      /Leave this key in the client/.test(guardAdvice.instead),
    'the guard does not tell the agent to move a Firebase web key to the server',
  );

  const sw = `importScripts('firebase-messaging-compat.js');firebase.initializeApp({apiKey: '${key}', messagingSenderId: '123456789', projectId: 'demo-app'});`;
  assert(
    ids(scanText(sw, 'https://app.test/firebase-messaging-sw.js')) === 'firebase_web_api_key',
    'the messaging service worker is recognised by its config too',
  );

  const env = `VITE_FIREBASE_API_KEY=${key}\nVITE_FIREBASE_AUTH_DOMAIN=demo-app.firebaseapp.com\n`;
  assert(
    ids(scanSource(env, '.env')) === 'firebase_web_api_key',
    'and so is a .env holding the Firebase config',
  );

  const maps = `const MAPS = "${key}"; loadMaps(MAPS);`;
  const plain = scanText(maps, 'bundle.js');
  assert(
    ids(plain) === 'google_api_key' && plain[0]?.severity === 'high',
    'a Google key with no Firebase config around it is still the high finding',
  );
  assert(
    ids(scanText(`const cfg = { apiKey: "${key}" }; maps(cfg)`, 'bundle.js')) === 'google_api_key',
    'the generic rule stays quiet on a value a vendor rule already named',
  );

  const unknown = scanText('const conf = { secret: "q8Zt3vK1mN5pR7wX2yB4" }', 'bundle.js');
  assert(
    ids(unknown) === 'generic_secret_assign',
    'the generic rule still fires on a value nothing else recognises',
  );

  // One key in several files is one finding that names them all.
  const merged = mergeRepeatedSecrets([
    ...scanText(firebaseConfig, 'https://app.test/_next/static/chunks/login.js'),
    ...scanText(sw, 'https://app.test/firebase-messaging-sw.js'),
    {
      id: 'leaky_header_x-powered-by',
      label: 'x',
      severity: 'low',
      why: '',
      evidence: 'x-powered-by: Next.js',
    },
  ]);
  assert(
    merged.filter((f) => f.id === 'firebase_web_api_key').length === 1,
    'two files, one finding',
  );
  const one = merged.find((f) => f.id === 'firebase_web_api_key')!;
  assert(
    one.source!.endsWith('login.js') && one.evidence!.includes('also in /firebase-messaging-sw.js'),
    'the first file stays the source, the others are named in the evidence',
  );
  assert(one.es?.evidence?.includes('también en') === true, 'in both languages');
  assert(
    merged.some((f) => f.id === 'leaky_header_x-powered-by'),
    'findings that are not secrets pass through',
  );
  const distinctKeys = mergeRepeatedSecrets([
    ...scanText(maps, 'a.js'),
    ...scanText(maps.replace(key, key.replace('Q', 'R')), 'b.js'),
  ]);
  assert(distinctKeys.length === 2, 'two different keys stay two findings');

  // The server header, judged by its version.
  const server = (v: string) =>
    checkHeaders(new Headers({ server: v })).filter((f) => f.id === 'leaky_header_server');
  assert(server('nginx').length === 0, 'server: nginx, no version — not a finding');
  assert(server('Netlify').length === 0, 'server: Netlify — not a finding');
  assert(
    server('nginx/1.18.0 (Ubuntu)').length === 1,
    'server: nginx/1.18.0 — the version is the finding',
  );
  assert(server('Apache/2.4.41').length === 1, 'server: Apache/2.4.41 — same');
  assert(
    checkHeaders(new Headers({ 'x-powered-by': 'Next.js' })).some(
      (f) => f.id === 'leaky_header_x-powered-by',
    ),
    'x-powered-by still counts: one line of config removes it',
  );

  // An unknown address redirected to a sign-in page.
  assert(redirectTarget('https://app.test/login') === '/login', 'a redirect to /login is recorded');
  assert(
    redirectTarget('https://app.test/') === undefined,
    'a redirect to the home page is the soft 404 itself',
  );
  assert(
    redirectTarget('https://app.test/en/vibeward-404-probe-7f3a91') === undefined,
    'a locale prefix that keeps the path is not a redirect away',
  );
  assert(redirectTarget(undefined) === undefined, 'no final URL, nothing recorded');
  const behindLogin = checkWeb({
    pages: [parsePage(goodHtml('/', 'Inicio'), 'https://x.test/')],
    files: goodFiles({ notFound: { status: 200, distinct: false, redirectedTo: '/login' } }),
    brokenAssets: [],
    jsBytes: 1000,
    consoleErrors: [],
  });
  assert(
    !behindLogin.some((f) => f.id === 'web_missing_404'),
    'behind a login: no "fake 404" finding',
  );
  const softHome = checkWeb({
    pages: [parsePage(goodHtml('/', 'Inicio'), 'https://x.test/')],
    files: goodFiles({ notFound: { status: 200, distinct: false } }),
    brokenAssets: [],
    jsBytes: 1000,
    consoleErrors: [],
  });
  assert(
    softHome.some((f) => f.id === 'web_missing_404'),
    'an SPA serving its home page for anything: still reported',
  );
  const why = webChecksNotEvaluated({
    pages: [parsePage(goodHtml('/', 'Inicio'), 'https://x.test/')],
    assetsChecked: 1,
    notFoundRedirect: '/login',
  }).get('web_missing_404');
  assert(
    !!why && why.en.includes('/login') && why.en.includes('siteType'),
    'the report says why it was not judged, and how to declare an app',
  );
}

console.log('\n45. A folder scan of a real repository — what git sees, and what each key is');
{
  const ids = (fs: Finding[]) => fs.map((f) => f.id).join(',');
  // Vendors told apart. Built at runtime: no key-shaped literal in the repository.
  const anthropic = ['sk-', 'ant-', 'api03-', 'F4ke'.repeat(10)].join('');
  const openrouter = ['sk-', 'or-', 'v1-', 'ab12'.repeat(16)].join('');
  const openai = ['sk-', 'proj-', 'F4ke'.repeat(10)].join('');
  assert(
    ids(scanSource(`ANTHROPIC_API_KEY=${anthropic}`, '.env')) === 'anthropic_key',
    'an Anthropic key is one Anthropic finding, not also an OpenAI one',
  );
  assert(
    ids(scanSource(`OPENROUTER_API_KEY=${openrouter}`, '.env')) === 'openrouter_key',
    'an OpenRouter key is named as OpenRouter',
  );
  assert(
    ids(scanSource(`OPENAI_API_KEY=${openai}`, '.env')) === 'openai_key',
    'an OpenAI key is still OpenAI',
  );

  const local = scanSource('DATABASE_URL=postgres://app:devpass123@localhost:5432/app', '.env');
  assert(local.length === 0, 'a database on localhost is not a leaked credential');
  assert(
    scanSource('DATABASE_URL=postgres://app:s3cr3tPassw0rd@db.example-prod.net:5432/app', '.env')[0]
      ?.id === 'db_connection_string',
    'a remote one still is',
  );

  const src = scanSource(`OPENAI_API_KEY=${openai}`, '.env')[0]!;
  assert(
    !/client JavaScript/.test(src.exploit ?? '') && /project's files/.test(src.exploit ?? ''),
    "a key in the project's files is not described as shipping in the browser",
  );
  const bundle = scanText(`const k="${openai}"`, 'https://app.test/main.js')[0]!;
  assert(/client JavaScript/.test(bundle.exploit ?? ''), 'a key in a served bundle still is');
  const localKey = asLocalOnly(src);
  assert(
    localKey.severity === 'low' &&
      /git ignores/.test(localKey.label) &&
      /never committed/.test(localKey.exploit ?? ''),
    'a key in an ignored, never-committed file is a low note about this machine',
  );

  // Android's google-services.json is Firebase too.
  const key = ['AIza', 'Sy', 'Fake'.repeat(8), 'Q'].join('');
  const gsj = `{"project_info":{"project_number":"123","project_id":"demo"},"client":[{"client_info":{"mobilesdk_app_id":"1:123:android:abc"},"api_key":[{"current_key":"${key}"}]}]}`;
  const android = scanSource(gsj, 'android/app/google-services.json');
  assert(
    ids(android) === 'firebase_android_api_key' &&
      /package name/.test(android[0]?.why ?? '') &&
      !/browser|referrer/i.test(`${android[0]?.why} ${android[0]?.exploit}`),
    "Android's key is named as Android, with only the Android restriction and no talk of a browser",
  );

  const plist = `<dict><key>API_KEY</key><string>${key}</string><key>GOOGLE_APP_ID</key><string>1:123:ios:abc</string><key>BUNDLE_ID</key><string>pe.app</string></dict>`;
  const ios = scanSource(plist, 'ios/Runner/GoogleService-Info.plist');
  assert(
    ids(ios) === 'firebase_ios_api_key' && /bundle ID/.test(ios[0]?.why ?? ''),
    "iOS's GoogleService-Info.plist key is named as iOS, restricted by bundle ID",
  );
  const plistDir = mkdtempSync(join(tmpdir(), 'vw-plist-'));
  mkdirSync(join(plistDir, 'ios'));
  writeFileSync(join(plistDir, 'ios', 'GoogleService-Info.plist'), plist);
  assert(
    scanFolder(plistDir, null).findings.some((f) => f.id === 'firebase_ios_api_key'),
    'a folder scan reads .plist files, where the iOS key lives',
  );
  rmSync(plistDir, { recursive: true, force: true });

  // A real repository: what git ignores is not read, except a .env, which is judged as local.
  const repo = mkdtempSync(join(tmpdir(), 'vw-repo-'));
  const git = (...a: string[]) =>
    spawnSync('git', ['-C', repo, '-c', 'user.email=t@t.test', '-c', 'user.name=t', ...a], {
      encoding: 'utf8',
    });
  if (git('init', '-q').status === 0) {
    mkdirSync(join(repo, 'src'), { recursive: true });
    mkdirSync(join(repo, 'vendor-sdk', 'example'), { recursive: true });
    writeFileSync(join(repo, '.gitignore'), '.env\nvendor-sdk/\n');
    writeFileSync(join(repo, '.env'), `OPENAI_API_KEY=${openai}\n`);
    writeFileSync(join(repo, 'vendor-sdk', 'example', 'config.ts'), `const k = "${anthropic}";\n`);
    writeFileSync(join(repo, 'src', 'app.ts'), 'export const x = 1;\n');
    const outside = mkdtempSync(join(tmpdir(), 'vw-outside-'));
    writeFileSync(join(outside, 'leak.ts'), `const k = "${openrouter}";\n`);
    symlinkSync(outside, join(repo, 'src', 'linked'));
    git('add', '-A');
    git('commit', '-qm', 'init');

    const view = gitView(repo);
    assert(
      view !== null && view.ignored.has('.env') && view.ignored.has('vendor-sdk/'),
      'git says what it ignores',
    );
    const scan = scanFolder(repo, view);
    assert(!scan.findings.some((f) => f.id === 'anthropic_key'), 'an ignored folder is not read');
    assert(
      !scan.findings.some((f) => f.id === 'openrouter_key'),
      'a symlink is not followed out of the repository',
    );
    const envKey = scan.findings.find((f) => f.id === 'openai_key');
    assert(envKey?.severity === 'low', 'the key in the ignored, never-committed .env is low');
    assert(
      !scan.findings.some((f) => f.id === 'committed_env_file'),
      'and an ignored .env is not "in the codebase"',
    );

    // The same .env, once committed, is in the history whatever the ignore file says now.
    git('add', '-f', '.env');
    git('commit', '-qm', 'oops');
    git('rm', '-q', '--cached', '.env');
    git('commit', '-qm', 'remove');
    const again = scanFolder(repo, gitView(repo));
    assert(
      again.findings.find((f) => f.id === 'openai_key')?.severity === 'critical',
      'an ignored .env that was ever committed is critical again: the key is in the history',
    );
    rmSync(outside, { recursive: true, force: true });
  }
  rmSync(repo, { recursive: true, force: true });

  // Headers set by a proxy count.
  const web = mkdtempSync(join(tmpdir(), 'vw-headers-'));
  writeFileSync(join(web, 'next.config.ts'), 'export default { reactStrictMode: true };\n');
  assert(
    scanFolder(web, null).findings.some((f) => f.id === 'nextjs_no_security_headers'),
    'next.config with no headers and nothing else: reported',
  );
  mkdirSync(join(web, 'infra'));
  writeFileSync(
    join(web, 'infra', 'site.conf'),
    'add_header Strict-Transport-Security "max-age=63072000" always;\n',
  );
  assert(
    !scanFolder(web, null).findings.some((f) => f.id === 'nextjs_no_security_headers'),
    'an nginx config that sets them: not reported',
  );
  rmSync(web, { recursive: true, force: true });

  // Pending items that point somewhere useful.
  const sig = emptySignals();
  collectSignals(sig, 'apps/api/src/config/env.ts', 'export const env = { port: 3000 };');
  collectSignals(sig, 'apps/api/src/jobs/cron.ts', 'cron.schedule("0 * * * *", run);');
  collectSignals(
    sig,
    'apps/api/src/routes/notes.ts',
    "app.get('/notes/:id', async (req) => db.note(req.params.id));",
  );
  assert(
    sig.serverEntry.size === 1 && sig.serverEntry.has('apps/api/src/routes/notes.ts'),
    'only a file that registers routes is a server entry point, not every file under api/',
  );
  const html = emptySignals();
  collectSignals(
    html,
    'app/layout.tsx',
    'const themeScript = `(function(){document.documentElement.dataset.theme="dark"})()`;\n<script dangerouslySetInnerHTML={{ __html: themeScript }} />',
  );
  collectSignals(html, 'app/post.tsx', '<div dangerouslySetInnerHTML={{ __html: post.body }} />');
  collectSignals(
    html,
    'app/x.tsx',
    'const t = `<b>${name}</b>`;\n<div dangerouslySetInnerHTML={{ __html: t }} />',
  );
  assert(
    [...html.htmlSinks].join(',') === 'app/post.tsx,app/x.tsx',
    'a fixed theme script is not a sink; a prop or an interpolated template is',
  );

  // Next steps that match what was found.
  const report = (fs: Finding[]) =>
    buildReport({
      target: '.',
      dateISO: '2026-11-20',
      findings: fs,
      rls: null,
      scanned: [],
      lang: 'en',
    }).markdown;
  const keyOnly = report([{ ...src, severity: 'critical' }]);
  assert(
    /rotate every exposed credential/.test(keyOnly) &&
      !/RLS/.test(keyOnly.split('Recommended next steps')[1] ?? ''),
    'a project whose critical is a key is not told to turn RLS on',
  );
  const rlsOnly = report([
    { id: 'rls_turned_off_notes', label: 'x', severity: 'critical', why: '' },
  ]);
  assert(
    /turn RLS on/.test(rlsOnly) && !/rotate every/.test(rlsOnly),
    'and one whose critical is RLS is not told to rotate keys',
  );
}

console.log('\n46. --history — a deleted key is still in the commit that added it');
{
  const openai = ['sk-', 'proj-', 'F4ke'.repeat(10)].join('');
  const other = ['sk-', 'proj-', 'D1ff'.repeat(10)].join('');
  // Parsing: only added lines count, per file, per commit.
  const log = [
    '\u0001bbbbbbb 2026-11-02',
    '+++ b/src/pay.ts',
    '+const k = process.env.KEY;',
    '-const k = "' + openai + '";',
    '\u0001aaaaaaa 2026-11-01',
    '+++ b/src/pay.ts',
    '+const k = "' + openai + '";',
    '+++ /dev/null',
    '+ignored',
  ].join('\n');
  const parsed = parseLog(log);
  assert(parsed.commits === 2 && parsed.hunks.length === 2, 'commits and files are split');
  assert(
    !parsed.hunks.some((h) => h.added.some((l) => l.includes('ignored'))),
    'a deleted file adds nothing',
  );
  const found = historyFindings(parsed.hunks);
  assert(
    found.length === 1 && found[0]!.id === 'git_history_openai_key',
    'the removal is not mistaken for a leak',
  );
  assert(
    found[0]!.source === 'src/pay.ts @ aaaaaaa (2026-11-01)',
    'the commit that introduced the key is named',
  );
  assert(
    /Rotate the key/.test(found[0]!.why) && /Rota la clave/.test(found[0]!.es?.why ?? ''),
    'the fix is rotation, in both languages',
  );

  const generic = historyFindings(
    parseLog(
      '\u0001ccccccc 2026-11-03\n+++ b/a.ts\n+const conf = { secret: "q8Zt3vK1mN5pR7wX2yB4" };',
    ).hunks,
  );
  assert(generic.length === 0, 'the generic api_key rule is left out of the history');

  const current = scanSource(`OPENAI_API_KEY=${openai}`, '.env');
  assert(onlyDeleted(found, current).length === 0, 'a key still in the tree is not reported twice');
  assert(onlyDeleted(found, []).length === 1, 'a key no longer in the tree is reported');

  // A real repository: a key deleted on main, one on an unmerged branch, one still present.
  const repo = mkdtempSync(join(tmpdir(), 'vw-hist-'));
  const git = (cwd: string, ...a: string[]) =>
    spawnSync('git', ['-C', cwd, '-c', 'user.email=t@t.test', '-c', 'user.name=t', ...a], {
      encoding: 'utf8',
    });
  if (git(repo, 'init', '-q', '-b', 'main').status === 0) {
    mkdirSync(join(repo, 'src'));
    writeFileSync(join(repo, 'src', 'pay.ts'), `const k = "${openai}";\n`);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'add');
    git(repo, 'tag', 'v1');
    writeFileSync(join(repo, 'src', 'pay.ts'), 'const k = process.env.KEY;\n');
    git(repo, 'commit', '-qam', 'move to env');
    git(repo, 'switch', '-qc', 'feature');
    writeFileSync(join(repo, 'src', 'other.ts'), `const k = "${other}";\n`);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'feature');
    git(repo, 'switch', '-q', 'main');

    const h = scanHistory(repo)!;
    assert(h.commits === 3 && !h.shallow && !h.capped, 'every commit on every branch is read');
    assert(
      h.findings.length === 2,
      'the key deleted on main and the one on the unmerged branch are both found',
    );
    assert(
      h.findings.some((f) => f.source?.startsWith('src/other.ts @')),
      'including the branch nobody merged',
    );
    assert(scanHistory(repo, 1)!.capped, 'a cap on commits is said, not hidden');

    const shallow = mkdtempSync(join(tmpdir(), 'vw-shallow-'));
    spawnSync('git', ['clone', '-q', '--depth', '1', `file://${repo}`, shallow], {
      encoding: 'utf8',
    });
    assert(
      scanHistory(shallow)?.shallow === true,
      'a shallow clone is recognised, so the report can say so',
    );
    rmSync(shallow, { recursive: true, force: true });
  }
  rmSync(repo, { recursive: true, force: true });
  const notRepo = mkdtempSync(join(tmpdir(), 'vw-norepo-'));
  assert(scanHistory(notRepo) === null, 'outside a repository there is no history to read');
  rmSync(notRepo, { recursive: true, force: true });
}

console.log('\n47. Pending items that point at the right files');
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

console.log('\n48. Commands that pass a secret to a local tool are not a network leak');
{
  const cmd = (c: string) => scanCommandMoment(c).map((r) => r.id);
  assert(
    cmd(`printf '%s\\n' "$SUDO_ADMIN" | ssh oracle-admin 'sudo -S systemctl restart app'`)
      .length === 0,
    'a sudo password piped to ssh is not flagged as a secret sent over the network',
  );
  assert(
    cmd('curl -H "Authorization: Bearer $API_TOKEN" https://api.example.test').includes(
      'cmd-secret-to-network',
    ),
    'a token interpolated into curl still is',
  );
}

console.log('\n49. What an older vibeward left behind, and the last details of a real review');
{
  const dir = mkdtempSync(join(tmpdir(), 'vw-leftover-'));
  mkdirSync(join(dir, '.claude'));
  mkdirSync(join(dir, 'test'));
  writeFileSync(
    join(dir, 'vibeward-report-..md'),
    '# Informe\n\n_Generado con vibeward v0.8.0 — análisis automatizado._\n',
  );
  writeFileSync(join(dir, 'informe-anual.md'), '# Informe anual de la empresa\n');
  writeFileSync(
    join(dir, '.claude', 'settings.json'),
    '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"npx vibeward@0.8.0 guard"}]}]}}',
  );
  writeFileSync(join(dir, 'test', 'fixture.ts'), "const cmd = 'npx vibeward@0.1.0 guard';");
  const found = scanFolder(dir, null).findings.map((f) => f.id);
  assert(
    found.some((id) => id.startsWith('vibeward_report_in_tree_')),
    'a report an older version wrote at the root is reported',
  );
  assert(
    !found.some((id) => id.includes('informe_anual')),
    'a markdown file that merely starts with "informe" is not',
  );
  assert(found.includes('vibeward_guard_outdated'), 'hooks pinned to an older guard are reported');
  assert(
    found.filter((id) => id === 'vibeward_guard_outdated').length === 1,
    'a version in a test file is not a hook',
  );
  rmSync(dir, { recursive: true, force: true });

  // A route parameter that names a public thing is not an ownership question.
  const quote = emptySignals();
  collectSignals(
    quote,
    'apps/api/src/routes/quotes.ts',
    "router.get('/quote/:ticker', (req) => price(req.params.ticker));",
  );
  collectSignals(quote, 'apps/api/src/routes/cards.ts', "router.get('/cards/:cardId', handler);");
  assert(
    !quote.serverWithIds.has('apps/api/src/routes/quotes.ts') &&
      quote.serverWithIds.has('apps/api/src/routes/cards.ts'),
    ':ticker is not an id; :cardId is',
  );

  // One Firebase web key in two apps: the advice names the trap.
  const key = ['AIza', 'Sy', 'Fake'.repeat(8), 'Q'].join('');
  const cfg = `const c={apiKey:"${key}",authDomain:"demo.firebaseapp.com",messagingSenderId:"1"}`;
  const two = mergeRepeatedSecrets([
    ...scanSource(cfg, 'apps/web/src/firebase.ts'),
    ...scanSource(cfg, 'apps/mcp/src/auth.ts'),
  ]);
  assert(
    /appears in 2 places/.test(two[0]?.why ?? '') &&
      /Aparece en 2 lugares/.test(two[0]?.es?.why ?? ''),
    'a web key in two apps says to restrict it to both domains',
  );

  // The exceljs remark only where exceljs is.
  const quoteOnly = 'export const esc = (v: string) => `"${v.replace(/"/g, \'""\')}"`;';
  assert(
    !/exceljs/.test(checkExportFormulaInjection('lib/csv.ts', quoteOnly)?.why ?? 'x'),
    'no exceljs remark in a file without exceljs',
  );
  assert(
    /exceljs/.test(
      checkExportFormulaInjection('svc/report.ts', `import ExcelJS from "exceljs";\n${quoteOnly}`)
        ?.why ?? '',
    ),
    'and the remark where the file also writes .xlsx with exceljs',
  );

  // A folder report's next steps point at the pending list, not at "a manual server review".
  const md = buildReport({
    target: '.',
    dateISO: '2026-11-20',
    findings: [],
    rls: null,
    scanned: [],
    lang: 'es',
    folder: true,
  }).markdown;
  assert(
    /Revisa a mano los pendientes/.test(md) && !/revisión manual del lado del servidor/.test(md),
    "a folder scan's next steps send the reader to the pending items",
  );
}

console.log(
  '\n50. Two more real projects — a long google-services.json, a VITE_ key, a Spanish escaper',
);
{
  const key = ['AIza', 'Sy', 'Fake'.repeat(8), 'Q'].join('');
  // A google-services.json with OAuth clients puts the key far from its app id.
  const oauth = Array.from(
    { length: 6 },
    (_, i) => `{"client_id":"${String(i).repeat(60)}.apps.googleusercontent.com","client_type":3}`,
  ).join(',');
  const gsj = `{"project_info":{"project_number":"1","project_id":"p"},"client":[{"client_info":{"mobilesdk_app_id":"1:1:android:a","android_client_info":{"package_name":"pe.app"}},"oauth_client":[${oauth}],"api_key":[{"current_key":"${key}"}]}]}`;
  assert(
    scanSource(gsj, 'android/app/google-services.json')
      .map((f) => f.id)
      .join() === 'firebase_android_api_key',
    'a google-services.json is recognised whole, however far the key sits from its app id',
  );

  // An ignored .env: local for a server secret, public for a browser-prefixed one.
  const openai = ['sk-', 'proj-', 'F4ke'.repeat(10)].join('');
  const repo = mkdtempSync(join(tmpdir(), 'vw-vite-'));
  const git = (...a: string[]) =>
    spawnSync('git', ['-C', repo, '-c', 'user.email=t@t.test', '-c', 'user.name=t', ...a], {
      encoding: 'utf8',
    });
  if (git('init', '-q').status === 0) {
    writeFileSync(join(repo, '.gitignore'), '.env\n');
    writeFileSync(
      join(repo, '.env'),
      `VITE_GOOGLE_MAPS_API_KEY=${key}\nVITE_OPENAI_KEY=${openai}\n`,
    );
    mkdirSync(join(repo, 'server'));
    writeFileSync(join(repo, 'server', '.env'), `OPENAI_API_KEY=${`${openai.slice(0, -4)}Zq9W`}\n`);
    writeFileSync(join(repo, 'server', '.gitignore'), '.env\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
    const found = scanFolder(repo, gitView(repo)).findings;
    const maps = found.find((f) => f.source?.startsWith('.env:1'));
    assert(
      maps?.id === 'google_browser_api_key' &&
        maps.severity === 'low' &&
        /referrer/i.test(maps.why),
      'VITE_GOOGLE_MAPS_API_KEY: a browser key to restrict, not "local, not leaked"',
    );
    const vite = found.find((f) => f.source?.startsWith('.env:2'));
    assert(
      vite?.severity === 'critical' && /ships in the build/.test(vite.label),
      'VITE_OPENAI_KEY: a secret that reaches the browser keeps its severity and says so',
    );
    const server = found.find((f) => f.source?.startsWith('server/.env'));
    assert(
      server?.severity === 'low' && /git ignores/.test(server.label),
      'a server-only key in an ignored .env stays local',
    );
  }
  rmSync(repo, { recursive: true, force: true });

  // An escaper with any name is recognised by what it does.
  const esc = emptySignals();
  collectSignals(
    esc,
    'src/autorizacion.ts',
    'function escapar(s: string) { return s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!); }\nel.innerHTML = `<li>${escapar(x)}</li>`;',
  );
  collectSignals(esc, 'src/raw.ts', 'el.innerHTML = `<li>${x}</li>`;');
  assert(
    [...esc.htmlSinks].join() === 'src/raw.ts',
    'a file with its own HTML escaper is not a sink; one without is',
  );
}

console.log('\n51. Flutter: firebase_options.dart is read, and each key named by its own app id');
{
  const k = (tag: string) => ['AIza', 'Sy', tag.repeat(8), 'Q'].join('');
  const dart = [
    'static const FirebaseOptions web = FirebaseOptions(',
    `  apiKey: '${k('Webb')}',`,
    "  appId: '1:123:web:abc',",
    "  messagingSenderId: '123',",
    "  projectId: 'demo',",
    ');',
    'static const FirebaseOptions android = FirebaseOptions(',
    `  apiKey: '${k('Andr')}',`,
    "  appId: '1:123:android:abc',",
    "  messagingSenderId: '123',",
    ');',
    'static const FirebaseOptions ios = FirebaseOptions(',
    `  apiKey: '${k('Iosx')}',`,
    "  appId: '1:123:ios:abc',",
    "  iosBundleId: 'pe.demo',",
    ');',
  ].join('\n');
  const found = scanSource(dart, 'lib/firebase_options.dart').map((f) => f.id);
  assert(
    found.join() === 'firebase_web_api_key,firebase_android_api_key,firebase_ios_api_key',
    'each key in firebase_options.dart is named by the app id that follows it, not by its neighbour',
  );
  const dir = mkdtempSync(join(tmpdir(), 'vw-dart-'));
  mkdirSync(join(dir, 'lib'));
  writeFileSync(join(dir, 'lib', 'firebase_options.dart'), dart);
  assert(
    scanFolder(dir, null).findings.filter((f) => f.id.startsWith('firebase_')).length === 3,
    'a folder scan reads .dart files',
  );
  mkdirSync(join(dir, 'test', 'models'), { recursive: true });
  writeFileSync(
    join(dir, 'test', 'models', 'user_test.dart'),
    "final user = User(token = 'q8Zt3vK1mN5pR7wX2yB4eba');",
  );
  const openai = ['sk-', 'proj-', 'F4ke'.repeat(10)].join('');
  writeFileSync(join(dir, 'test', 'api_test.dart'), `const key = '${openai}';`);
  const inTests = scanFolder(dir, null).findings.map((f) => f.id);
  assert(
    !inTests.includes('generic_secret_assign'),
    'a token = "…" fixture in a test file is not reported',
  );
  assert(inTests.includes('openai_key'), 'a real vendor key in a test file still is');
  rmSync(dir, { recursive: true, force: true });
}

console.log('\n52. An env file is judged by what is in it, not by what it is called');
{
  // The values below are invented. A sample holds placeholders; a real file holds values.
  const sample = [
    'NODE_ENV=production',
    'PORT=3016',
    'DATABASE_URL=postgresql://app_user:replace-me@db.internal:5432/app',
    'DB_USER=app_user',
    'DB_PASSWORD=replace-me',
    'JWT_SECRET=replace-with-long-random-secret',
    'JWT_EXPIRES_IN=8h',
    'ADMIN_EMAIL=admin@example.org',
    'ADMIN_PASSWORD=',
    'STRIPE_SECRET_KEY=sk_live_your_key_here',
    'OPENAI_API_KEY=<tu-clave-aqui>',
    'MCP_ALLOW_PASSWORD_API_KEY=false',
    'OAUTH_STORE_FILE=./data/oauth.json',
    'GOOGLE_APPLICATION_CREDENTIALS=./service-account.json',
    'SESSION_SECRET=${SESSION_SECRET}',
    'CORS_ORIGIN=https://app.example.org',
  ].join('\n');
  assert(
    realEnvValues(sample).length === 0,
    'placeholders, flags, paths and plain config are not real values',
  );

  const real = [
    'DB_PASSWORD=Kq9!vR2mZx',
    'DATABASE_URL="postgres://app:Kq9!vR2mZx@db.prod-cluster.net/app"',
    'export JWT_SECRET=4f9c2e7a1b8d6c3e5f0a9b8c7d6e5f4a',
    'PORT=3000',
  ].join('\r\n');
  const names = realEnvValues(real);
  assert(
    names.join() === 'DB_PASSWORD,DATABASE_URL,JWT_SECRET',
    `a password, a credential inside a URL and an exported secret are real — got ${names.join()}`,
  );
  assert(
    realEnvValues('NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_abc123def456').length === 0,
    'a key that is public by design is not a leaked value',
  );

  // Words that stand in for values: how samples are written, in any project.
  const words = [
    'DB_PASSWORD=password',
    'DB_ROOT_PASSWORD=root',
    'JWT_SECRET=dev-secret-cambiar',
    'WEBHOOK_SECRET=random-long-secret',
    'BOT_API_KEY=internal-api-key-for-bots',
    'MARKET_API_KEY=api-key',
  ].join('\n');
  assert(
    realEnvValues(words, { sample: true }).length === 0,
    'in a sample, words standing in for values are not real values',
  );
  assert(
    realEnvValues(words).length === 6,
    'the same words in a real .env are values in git: there a weak password is still a password',
  );
  assert(
    realEnvValues(
      [
        'ACCESS_TOKEN_EXPIRES_IN=15m',
        'REFRESH_TOKEN_TTL=7d',
        'TOKEN_MODE=query',
        'DATABASE_URL=postgres://app:Kq9!vR2mZx@localhost:5432/app',
        'CACHE_URL=redis://default:Kq9!vR2mZx@127.0.0.1:6379',
      ].join('\n'),
    ).length === 0,
    'durations, modes and a database on this machine are not leaked values',
  );
  assert(
    realEnvValues('API_TOKEN=9f8e7d6c5b4a39281706f5e4d3c2b1a0', { sample: true }).join() ===
      'API_TOKEN',
    'a generated token in a sample is real',
  );

  const dir = mkdtempSync(join(tmpdir(), 'vw-envfiles-'));
  const files: Record<string, string> = {
    '.env.staging.example': sample,
    'web/.env.local.example': 'NEXT_PUBLIC_API_URL=http://localhost:3001/api\n',
    '.env.example': 'DB_PASSWORD=Kq9!vR2mZx\n',
    'production.env': 'API_TOKEN=9f8e7d6c5b4a39281706f5e4d3c2b1a0\n',
    'api/.env': 'DB_PASSWORD=\nJWT_SECRET=changeme\n',
  };
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  const envFindings = scanFolder(dir, null).findings.filter((f) => f.id === 'committed_env_file');
  const at = (rel: string) => envFindings.find((f) => f.source === rel);
  assert(
    !at('.env.staging.example') && !at(join('web', '.env.local.example')),
    'a sample with only placeholders is not reported, whatever comes before .example',
  );
  assert(
    at('.env.example')?.severity === 'high' &&
      /DB_PASSWORD/.test(at('.env.example')?.evidence ?? ''),
    'a real password in a file called .env.example is high, and the evidence names it',
  );
  assert(
    !(at('.env.example')?.evidence ?? '').includes('Kq9'),
    'the evidence names the variable, never its value',
  );
  assert(
    at('production.env')?.severity === 'high',
    'a file called production.env is an env file too',
  );
  assert(
    at(join('api', '.env'))?.severity === 'low',
    'a committed .env with only placeholders is low: nothing leaks yet, the next value would',
  );
  rmSync(dir, { recursive: true, force: true });
}

console.log('\n53. Repeated findings are one finding, and every place is kept');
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

console.log('\n54. A secret has to be shaped like one');
{
  // Every value below is invented, built from the shapes found in 27 public apps.
  const none = (text: string, path = 'src/a.ts') => scanSource(text, path).length === 0;
  assert(
    none(
      '<loc>https://example.org/company/sk-coffee-roasters-ltd-limassol</loc>',
      'public/sitemap.xml',
    ),
    'a URL slug that starts with sk- is not an OpenAI key',
  );
  assert(
    none(
      'CONSTRAINT re_sale_items_user_id_fkey FOREIGN KEY (user_id)',
      'supabase/migrations/1.sql',
    ),
    'a foreign key called re_… is not a Resend key',
  );
  assert(
    none(
      `const k = "${['sk-', 'ant-', 'api03-', 'abcdefghijklmnopqrstuvwxyz0123456789AB'].join('')}"`,
    ),
    'an invented key with the alphabet in it is not an Anthropic key',
  );
  assert(
    none(`const k = "${['sk-', 'proj-', 'x'.repeat(40)].join('')}"`),
    'nor is one made of a repeated character',
  );
  assert(
    scanSource(
      `const k = "${['sk-', 'ant-', 'api03-', 'F4ke'.repeat(10)].join('')}"`,
      'src/a.ts',
    )[0]?.id === 'anthropic_key',
    'a key with the shape of a generated one is still found',
  );

  const begin = ['-----BEGIN ', 'PRIVATE KEY-----'].join('');
  const end = ['-----END ', 'PRIVATE KEY-----'].join('');
  assert(
    none(`const pem = raw.replace(/${begin}|${end}/g, '').replace(/\\s/g, '');`),
    'code that strips the PEM header holds no key',
  );
  assert(
    none(`if (!pem.includes('-----BEGIN')) pem = '${begin}\\n' + pem + '\\n${end}';`),
    'nor does code that puts the header back',
  );
  assert(
    none(`//   APNS_KEY_P8 - the whole .p8 file (PEM, "${begin}" ...)`),
    'nor a comment naming it',
  );
  const body = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7F4keK3y9Q2'; // invented
  assert(
    scanSource(`"private_key": "${begin}\\n${body}\\n${end}\\n"`, 'service-account.json')[0]?.id ===
      'private_key_block',
    'a key with a body is found, escaped newlines and all',
  );
  assert(
    scanSource(`const key = \`${begin}\n${body}\n${end}\`;`, 'src/sign.ts')[0]?.id ===
      'private_key_block',
    'and on real newlines',
  );

  for (const [url, what] of [
    ['postgresql://postgres:<PASSWORD>@db.abcdefghijkl.supabase.co:5432/postgres', '<PASSWORD>'],
    [
      'postgresql://postgres:[YOUR-PASSWORD]@db.abcdefghijkl.supabase.co:5432/postgres',
      '[YOUR-PASSWORD]',
    ],
    ['postgresql://postgres:${POSTGRES_PASSWORD}@postgres:5432/evolution', '${POSTGRES_PASSWORD}'],
    ['postgres://authenticator${AUTH_PW:+:$AUTH_PW}@$TCP:5432/app', 'a shell expansion'],
  ] as const) {
    assert(
      none(`DATABASE_URL=${url}`, 'docs/setup.md'),
      `a connection string with ${what} holds no password`,
    );
  }

  assert(
    none(
      "sed -E 's#postgresql://[^:]+:[^@]+@#postgresql://user:[REDACTED]@#g' .env.local",
      'scripts/README.md',
    ),
    'a sed command that redacts connection strings is not one',
  );
  assert(
    realEnvValues('VAPID_PUBLIC_KEY=BNq3x8F4keKey9Lm2Wq7Zt5Yp1Rs6Uv0Xw', {}).length === 0 &&
      realEnvValues('NEXT_PUBLIC_STRIPE_SECRET_KEY=sk9F4keKey9Lm2Wq7Zt5', {}).length === 1,
    'a key called public is public; a secret behind a NEXT_PUBLIC_ prefix is still a secret',
  );

  assert(
    none(`const t = "ghp_${'SECRET'}${'0'.repeat(30)}"`, 'src/alerts.test.ts') &&
      none(`const t = "ghp_${'abcdefghijklmnopqrstuvwxyz0123456789'}"`, 'src/report.test.ts'),
    'a GitHub token typed by hand is not one, though its length is right',
  );
  assert(
    none(`aws_access_key_id = ${['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('')}`, 'docs/aws.md'),
    "AWS's own documentation key is not a leaked key",
  );
  assert(
    scanSource(`const t = "ghp_${'F4keKey9'.repeat(4)}Ab1c"`, 'src/a.ts')[0]?.id === 'github_token',
    'a GitHub token with a generated shape is still found',
  );
  assert(
    none('DATABASE_URL=postgres://user:s3cr3tPassw0rd@example.invalid:5432/app', 'test/x.ts') &&
      none('DATABASE_URL=postgres://user:s3cr3tPassw0rd@db.example.com:5432/app', 'docs/x.md') &&
      none('DATABASE_URL=postgres://user:s3cr3tPassw0rd@db.staging.test/app', 'test/x.ts'),
    'a connection string to a domain reserved for examples and tests holds no credential',
  );

  const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
  const handMade = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'user-1' })}.c2lnbmF0dXJl`;
  assert(
    none(
      `fetch(url, { headers: { Authorization: "Bearer ${handMade}" } })`,
      'supabase/functions/x/test.ts',
    ),
    'a JWT with a hand-written signature is not a bearer token anyone accepts',
  );
  const shortService = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role: 'service_role' })}.c2lnbmF0dXJl`;
  assert(none(`const k = "${shortService}"`), 'nor a service_role one');
  assert(
    scanSource(`const k = "${fakeJwt('service_role')}"`, 'src/a.ts')[0]?.id ===
      'supabase_service_role',
    'a signed service_role JWT is still critical',
  );
}

console.log('\n55. Migrations are judged by what they leave behind');
{
  // A migration Bolt set aside never ran: what it would have done is not in the database.
  const dir = mkdtempSync(join(tmpdir(), 'vibeward-discarded-'));
  const view = 'CREATE OR REPLACE VIEW user_emails AS SELECT u.id, u.email FROM auth.users u;';
  mkdirSync(join(dir, '.bolt', 'supabase_discarded_migrations'), { recursive: true });
  mkdirSync(join(dir, 'supabase', 'migrations'), { recursive: true });
  writeFileSync(join(dir, '.bolt', 'supabase_discarded_migrations', '001.sql'), view);
  writeFileSync(join(dir, 'supabase', 'migrations', '002.sql'), view);
  const read = scanFolder(dir, null).migrations.map((m) => m.path.split(/[\\/]/).join('/'));
  assert(
    !read.some((p) => p.includes('discarded')) && read.includes('supabase/migrations/002.sql'),
    'a discarded Bolt migration is not read as the schema; the same SQL in supabase/migrations is',
  );
  rmSync(dir, { recursive: true, force: true });
}
{
  // Every name below is invented. Files are given out of order on purpose: they apply by name.
  const run = (...sql: string[]) =>
    analyzeMigrations(
      sql.map((content, i) => ({ path: `supabase/migrations/00${i + 1}.sql`, content })).reverse(),
      { supabaseContext: true },
    );
  const ids = (fs: Finding[]) => fs.map((f) => f.id);
  const table = 'CREATE TABLE notes (id uuid primary key, owner uuid);';
  const on = 'ALTER TABLE notes ENABLE ROW LEVEL SECURITY;';
  const off = 'ALTER TABLE notes DISABLE ROW LEVEL SECURITY;';

  assert(
    !ids(run(table + on, off, on)).includes('rls_turned_off_notes'),
    'RLS switched off and back on later: nothing to report',
  );
  const stillOff = run(table + on, off);
  assert(
    ids(stillOff).includes('rls_turned_off_notes') &&
      stillOff.find((f) => f.id === 'rls_turned_off_notes')?.source ===
        'supabase/migrations/002.sql:1',
    'switched off in the last word about it: reported where it was switched off',
  );
  assert(
    !ids(stillOff).includes('rls_disabled_notes'),
    'and not also as a table created without RLS',
  );

  const open = 'CREATE POLICY "all notes" ON notes FOR ALL TO authenticated USING (true);';
  const drop = 'DROP POLICY IF EXISTS "all notes" ON notes;';
  const own =
    'CREATE POLICY "own notes" ON notes FOR ALL TO authenticated USING (auth.uid() = owner);';
  assert(
    !ids(run(table + on + open, drop + own)).includes('permissive_policy'),
    'an open policy a later migration dropped is not reported',
  );
  const reopened = run(table + on + open, drop + open);
  assert(
    reopened.filter((f) => f.id === 'permissive_policy').length === 1 &&
      reopened.find((f) => f.id === 'permissive_policy')?.source ===
        'supabase/migrations/002.sql:1',
    'dropped and created again: reported once, at the version that is live',
  );
  assert(
    !ids(run(table + on + own, drop + own)).some((id) => id.startsWith('policy_dropped')),
    'a policy dropped and created again is not a dropped policy',
  );
  assert(
    ids(run(table + on + own, 'DROP POLICY "own notes" ON notes;')).includes(
      'policy_dropped_notes',
    ),
    'a table left with no policy at all is',
  );
  assert(
    ids(analyzeMigrations([{ path: 'x.sql', content: 'DROP POLICY "p" ON notes;' }])).includes(
      'policy_dropped_notes',
    ),
    'and the guard, reading one new migration, still sees a drop nothing replaces',
  );

  const fn = (mode: string) =>
    `CREATE OR REPLACE FUNCTION is_admin() RETURNS boolean LANGUAGE plpgsql ${mode} AS $$ begin return true; end $$;`;
  assert(
    run(fn('SECURITY DEFINER'), fn('SECURITY DEFINER'), fn('SECURITY DEFINER')).filter(
      (f) => f.id === 'security_definer',
    ).length === 1,
    'a function redefined three times is one function',
  );
  assert(
    !ids(run(fn('SECURITY DEFINER'), fn('SECURITY INVOKER'))).includes('security_definer'),
    'redefined as SECURITY INVOKER: no longer runs as its owner',
  );
  assert(
    !ids(run(fn('SECURITY DEFINER'), 'DROP FUNCTION IF EXISTS is_admin();')).includes(
      'security_definer',
    ),
    'dropped: gone',
  );

  const loop = `CREATE TABLE a (id int); CREATE TABLE b (id int);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['a','b'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;`;
  assert(
    !ids(run(loop)).some((id) => id.startsWith('rls_disabled_')),
    'RLS enabled in a loop over the table names counts',
  );
  const everyTable = `CREATE TABLE a (id int); CREATE TABLE b (id int);
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.tablename);
  END LOOP;
END $$;`;
  assert(
    !ids(run(everyTable)).some((id) => id.startsWith('rls_disabled_')),
    'and so does a loop over every table in public',
  );
  assert(
    !ids(
      run(
        'CREATE SCHEMA core; CREATE TABLE core.users (id int);',
        'CREATE POLICY p ON x USING (auth.uid() = id);',
      ),
    ).some((id) => id.startsWith('rls_disabled_')),
    'a table in another schema is not read as a table called core, and is not served by the API',
  );
  assert(
    ids(run('CREATE POLICY "public files" ON storage.objects FOR DELETE USING (true);')).includes(
      'permissive_policy',
    ),
    'an open policy on storage.objects is still reported',
  );
  assert(
    !ids(
      run(table + on + 'GRANT INSERT ON notes TO anon;', 'REVOKE INSERT ON notes FROM anon;'),
    ).some((id) => id.startsWith('grant_anon_')),
    'a grant to anon revoked later is not reported',
  );

  const unsafe = `CREATE OR REPLACE FUNCTION find(q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN EXECUTE 'select * from notes where body = ''' || q || ''''; END $$;`;
  const safe = `CREATE OR REPLACE FUNCTION find(q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN EXECUTE 'select * from notes where body = $1' USING q; END $$;`;
  assert(
    ids(run(unsafe)).some((id) => id.startsWith('dynamic_sql_')) &&
      !ids(run(unsafe, safe)).some((id) => id.startsWith('dynamic_sql_')),
    'SQL built from the caller is reported until a later version passes it with USING',
  );
}

console.log(`\n${fail === 0 ? '✅' : '❌'}  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
