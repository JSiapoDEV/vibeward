// The folder scan: what git sees, the history, env files and leftovers.
// Synthetic data only: no real secrets, and nothing external is touched.

import { scanText, scanSource } from '../src/checks/secrets.js';
import { buildReport } from '../src/reporters/markdown.js';
import { checkExportFormulaInjection } from '../src/checks/backend.js';
import { scanFolder } from '../src/scanners/folder.js';
import { collectSignals, emptySignals } from '../src/checks/review-signals.js';
import { asLocalOnly, mergeRepeatedSecrets } from '../src/checks/secrets.js';
import { gitView } from '../src/scanners/folder.js';
import { realEnvValues } from '../src/checks/env-file.js';
import { historyFindings, onlyDeleted, parseLog, scanHistory } from '../src/scanners/history.js';
import { spawnSync } from 'node:child_process';
import { symlinkSync } from 'node:fs';
import type { Finding } from '../src/core/types.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { assert, done } from './harness.js';

console.log('\n1. A folder scan of a real repository — what git sees, and what each key is');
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

console.log('\n2. --history — a deleted key is still in the commit that added it');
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

console.log('\n3. What an older vibeward left behind, and the last details of a real review');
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
  '\n4. Two more real projects — a long google-services.json, a VITE_ key, a Spanish escaper',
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

console.log('\n5. An env file is judged by what is in it, not by what it is called');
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

done();
