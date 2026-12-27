// Secret detection: keys in bundles, source files, returned data and configs.
// Synthetic data only: no real secrets, and nothing external is touched.

import {
  scanText,
  scanCrawledPages,
  scanSource,
  scanReturnedData,
  extractSupabaseConfig,
} from '../src/checks/secrets.js';
import { checkHeaders } from '../src/checks/headers.js';
import { checkWeb, webChecksNotEvaluated } from '../src/checks/web.js';
import { parsePage } from '../src/checks/page.js';
import { scanCommandMoment, scanWriteMoment } from '../src/guard/moments.js';
import { scanFolder } from '../src/scanners/folder.js';
import { isPublicByDesign, mergeRepeatedSecrets } from '../src/checks/secrets.js';
import { realEnvValues } from '../src/checks/env-file.js';
import { redirectTarget } from '../src/http/crawl.js';
import type { Finding } from '../src/core/types.js';
import { createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, done } from './harness.js';
import { fakeJwt, goodHtml, goodFiles } from './fixtures.js';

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

console.log('\n3. Context fields on detected findings');
{
  const serviceJwt = fakeJwt('service_role');
  const [f] = scanText(`const key = "${serviceJwt}"`, 'bundle.js').filter(
    (x) => x.id === 'supabase_service_role',
  );
  assert(f?.cwe === 'CWE-798', 'finding carries a CWE');
  assert((f?.exploit?.length ?? 0) > 0, 'finding carries an exploit path');
  assert((f?.references?.length ?? 0) > 0, 'finding carries references');
}

console.log('\n4. Source scan with line numbers (white-box)');
{
  const src = `const a = 1;\nconst stripe = "sk_live_${'F4keKey9'.repeat(4)}";\n`;
  const [f] = scanSource(src, 'src/pay.ts').filter((x) => x.id === 'stripe_secret');
  assert(f?.source === 'src/pay.ts:2', 'reports file:line for a source secret');
}

console.log('\n5. New-format Supabase keys (sb_secret_ / sb_publishable_)');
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

console.log('\n6. Secrets inside returned data (Moltbook DM pattern)');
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

console.log('\n7. Secret detection — precision, checked against real deployed apps');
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

console.log('\n8. What inflated a real report — one key four times, a public key called a leak');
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

console.log('\n9. Commands that pass a secret to a local tool are not a network leak');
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

console.log('\n10. Flutter: firebase_options.dart is read, and each key named by its own app id');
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

console.log('\n11. A secret has to be shaped like one');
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

console.log('\n12. Stand-ins are not secrets, and real secrets that look like them still are');
{
  // Every value below is invented.
  const none = (text: string, path = 'src/a.ts') => scanSource(text, path).length === 0;
  const ids = (text: string, path = 'src/a.ts') => scanSource(text, path).map((f) => f.id);

  // The Supabase CLI signs a local stack's keys with a secret it prints, so anyone can mint
  // them. The key is harmless only where the server it goes to turns it away or is this machine.
  const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
  const signed = (payload: object, secret: string): string => {
    const head = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}`;
    return `${head}.${createHmac('sha256', secret).update(head).digest('base64url')}`;
  };
  const service = { iss: 'supabase-demo', role: 'service_role', exp: 1983812996 };
  const demo = signed(service, 'super-secret-jwt-token-with-at-least-32-characters-long');
  const client = (url: string) => `const db = createClient("${url}", "${demo}");`;
  assert(
    none(client('http://127.0.0.1:54321'), 'scripts/seed-local-db.js'),
    'the demo service_role key sent to the local stack is not a leak',
  );
  assert(
    none(`SUPABASE_URL=http://kong:8000\nSERVICE_KEY="${demo}"`, 'scripts/seed.sh'),
    "nor sent to the local stack's own gateway",
  );
  assert(
    none(client('https://qwmrtzkpbnvxclhgdsfa.supabase.co')),
    'nor sent to a hosted project, which signs with its own secret and refuses it',
  );
  for (const [url, where] of [
    ['https://db.my-app.com', 'a server of its own'],
    ['http://203.0.113.7:54321', "the CLI's port on another machine"],
  ] as const) {
    assert(
      ids(client(url))[0] === 'supabase_service_role',
      `sent to ${where}, it is critical: that server trusts the published secret`,
    );
  }
  assert(
    ids(`const key = "${demo}"`, 'scripts/seed-local-db.js')[0] === 'supabase_service_role',
    'with no server named, it stays critical',
  );
  assert(
    isPublicByDesign(demo, 'SUPABASE_URL=http://127.0.0.1:54321') &&
      !isPublicByDesign(demo, 'SUPABASE_URL=https://db.my-app.com') &&
      !isPublicByDesign(demo),
    'an env file reads it the same way: public only next to a local or hosted URL',
  );
  assert(
    realEnvValues(`SUPABASE_URL=https://db.my-app.com\nSUPABASE_SERVICE_ROLE_KEY=${demo}\n`)
      .length === 1 &&
      realEnvValues(`SUPABASE_URL=http://localhost:54321\nSUPABASE_SERVICE_ROLE_KEY=${demo}\n`)
        .length === 0,
    'a committed .env with the demo key counts when its URL is remote',
  );
  assert(
    ids(`const key = "${signed(service, 'a-secret-only-this-project-has-7Qx2')}"`)[0] ===
      'supabase_service_role',
    'the same claims signed with any other secret are critical anywhere',
  );

  assert(
    none("const env = { SLACK_BOT_TOKEN: 'xoxb-test-token' };", 'src/notify.test.ts'),
    'a Slack token made of words is not one',
  );
  const slack = ['xoxb', '2048193775', '7301846629518', 'Rk4wQz8TnB2vLm6pXs9JhY3d'].join('-');
  assert(ids(`const t = "${slack}"`)[0] === 'slack_token', 'one shaped as Slack issues it is');

  for (const [url, what] of [
    ['postgres://u:x@db.qwmrtzkpbnvxclhgdsfa.supabase.co:5432/postgres', 'a one-letter password'],
    [
      'postgresql://postgres:synthetic-password@postgres:5432/app',
      'a password that says it is synthetic',
    ],
    ['psql postgres://usuario:senha@host/banco', '"password" in Portuguese'],
    ["'postgresql://postgres:segredo@db.' + REF + '.supabase.co'", '"secret" in Portuguese'],
    ['postgres://u:fixture-secret@db/test', 'a fixture for a password'],
    ['postgresql://u:pa/ss@db.example.supabase.co:5432/postgres', 'an example host'],
  ] as const) {
    assert(
      none(`const raw = '${url}';`, 'scripts/probe.mjs'),
      `a connection string with ${what} holds no password`,
    );
  }
  assert(
    none(
      'die "DATABASE_URL must be postgres://user[:password]@127.0.0.1|localhost|[::1]:port/db"',
      'scripts/check-db.sh',
    ),
    'a line that spells out the syntax is not a connection string',
  );
  for (const password of ['Password2024', 'Kp7<vR2...mXq9']) {
    assert(
      ids(`const url = "postgres://app:${password}@db.prod-cluster.net:5432/app";`)[0] ===
        'db_connection_string',
      `a real-looking password is still critical (${password.length} characters)`,
    );
  }
  // What a person sets often holds one of the stand-in words. A word inside a longer password,
  // a digit, or a short password on a real server: a real credential, and a weak one.
  for (const url of [
    'mongodb+srv://admin:ChangeMe2024!@cluster0.ab1cd.mongodb.net/app',
    'postgres://postgres.qwmrtzkpbnvxclhgdsfa:Yourstruly-2025@aws-0-us-east-1.pooler.supabase.com:6543/postgres',
    'postgresql://postgres:MyDummyPass2024@db.qwmrtzkpbnvxclhgdsfa.supabase.co:5432/postgres',
    'postgres://app:Redacted99@db.prod-cluster.net:5432/app',
    'postgres://app:Gravel-Sample-Quilt@db.prod-cluster.net:5432/app',
    'postgres://admin:9z@34.120.5.6:5432/prod',
  ]) {
    assert(
      ids(`const url = "${url}";`)[0] === 'db_connection_string',
      `a real password that resembles a stand-in is still critical (${url.split('@')[0]!.split(':').pop()})`,
    );
  }
  for (const password of [
    'YOUR_DB_PASSWORD',
    'YourDbPassword',
    'yourdbpassword',
    'your-password-here',
    'enter_password',
    'xxx-fixture-xxx',
    'synthetic-only',
    'clave',
    'contraseña',
    'passwort',
    'secreto',
  ]) {
    assert(
      none(`const url = "postgres://app:${password}@db:5432/app";`),
      `a password made only of stand-in words is not one (${password})`,
    );
  }
  for (const url of [
    'postgresql://postgres:a@db.abcd.supabase.co:5432/postgres',
    'postgresql://user:pw@host/db',
    'postgresql://postgres.abcd:a@aws-0-sa-east-1.pooler.supabase.com:6543/postgres',
    'postgres://postgres:aa@db.bbbbbbbbbbbbbbbbbbbb.supabase.co:5432/postgres',
  ]) {
    assert(
      none(`const url = "${url}";`),
      `a short password with a made-up host is not one (${url.split('@')[1]})`,
    );
  }
  assert(
    ids('const url = "postgres://postgres:Kq7vR2mXp9Lz@db.abcd.supabase.co:5432/postgres";')[0] ===
      'db_connection_string',
    'a real-looking password stays critical even where the host was made up: it may be real',
  );
  assert(
    ids('| prod | postgres://app:Kq7vR2mXp9Lz@db.prod-cluster.net:5432|')[0] ===
      'db_connection_string',
    'a connection string in a table cell ends at the cell',
  );

  // A stand-in is judged with the server it points at. On one anyone can reach, a password
  // that reads like a stand-in is a default someone kept, or a weak one someone chose.
  for (const [url, what] of [
    ['mongodb://root:example@45.76.10.20:27017/admin', "the official images' example password"],
    [
      'postgres://postgres:your-super-secret-and-long-postgres-password@45.76.10.20:5432/postgres',
      "self-hosted Supabase's default password",
    ],
    ['postgres://admin:ChangeMe!@db.mycompany.com:5432/app', 'a weak password with no digit'],
    ['postgres://admin:suicide@db.mycompany.com:5432/app', 'a word that splits into stand-ins'],
    ['postgres://pg:pg@34.120.5.6:5432/prod', 'a two-letter user and password'],
    ['postgres://ab:x9@prod-db.mycompany.com/app', 'a two-letter user and password'],
  ] as const) {
    assert(
      ids(`const url = "${url}";`)[0] === 'db_connection_string',
      `on a public server, ${what} is critical`,
    );
  }
  for (const host of ['db.prod-cluster.net:5432', 'db.qwmrtzkpbnvxclhgdsfa.supabase.co:5432']) {
    assert(
      ids(`const url = "postgres://app:YOUR_DB_PASSWORD@${host}/app";`)[0] ===
        'db_connection_string',
      `the same stand-in on a server anyone can reach is critical (${host.split(':')[0]})`,
    );
  }
  // What only a test writes, wherever it points: one character for the user and the password,
  // an address reserved for documentation, a pooler user whose project ref is not one.
  for (const url of [
    'postgresql://u:a@db.my-client.com:5432/postgres',
    'mysql://app:Kq7vR2mXp9Lz@203.0.113.9/db',
    'postgresql://app:Kq7vR2mXp9Lz@[2001:db8::5]:5432/postgres',
    'postgresql://app:Kq7vR2mXp9Lz@db.exemplo.com/postgres',
    'postgresql://postgres.YOUR-PROJECT-REF:Kq7vR2mXp9Lz@aws-0-sa-east-1.pooler.supabase.com:6543/postgres',
  ]) {
    assert(
      none(`const url = "${url}";`),
      `a test's connection string is not one (${url.split('@')[1]})`,
    );
  }
  const started = performance.now();
  scanSource(`const u = "postgres://admin:${'x'.repeat(4000)}q@db.mycompany.com/x";`, 'src/a.ts');
  assert(performance.now() - started < 1000, 'a very long password is read at once');

  // Every address a file sets counts, not only the one that looks like Supabase's.
  for (const [text, where] of [
    [
      `const url = import.meta.env.PROD ? "https://supabase.myvps.net" : "http://localhost:54321";\nexport const db = createClient(url, "${demo}");`,
      'in the other branch of a ternary',
    ],
    [
      `export const config = { url: "https://supabase.myvps.net" }; // local: http://localhost:54321\nconst key = "${demo}";`,
      "an object's url",
    ],
    [
      `const url = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";\nconst db = createClient(url, "${demo}");`,
      'whatever the deployment sets',
    ],
  ] as const) {
    assert(
      ids(text)[0] === 'supabase_service_role',
      `the demo key is critical when its server is ${where}`,
    );
  }
  assert(
    realEnvValues(
      `SUPABASE_URL_PROD=https://api.myvps.net\nSUPABASE_URL_LOCAL=http://localhost:54321\nSUPABASE_SERVICE_ROLE_KEY=${demo}\n`,
    ).length === 1 &&
      realEnvValues(
        `API_EXTERNAL_URL=https://api.myvps.net\nSUPABASE_URL=http://kong:8000\nSUPABASE_SERVICE_ROLE_KEY=${demo}\n`,
      ).length === 1,
    'a committed .env with the demo key counts when any address in it is remote',
  );

  const bearer = (value: string) =>
    `const secret = '${value}';\nfetch(u, { headers: { authorization: 'Bearer ' + secret } });`;
  assert(
    !ids(
      bearer('fixture-worker-secret-8f3k2m9q4z'),
      'src/app/api/worker/__tests__/route.test.ts',
    ).includes('hardcoded_bearer'),
    'a fixture behind Bearer is not a token',
  );
  assert(
    ids(bearer('wk8f3K2m9Q4zLx7Rt5Vb')).includes('hardcoded_bearer'),
    'a generated value behind Bearer still is',
  );
  const posthog = (prefix: string) => [prefix, 'Xq7mK2pL9vR4tN8wB3zY6cD1fG5hJ0sA'].join('_');
  assert(
    none(bearer(posthog('phc')), 'supabase/functions/_shared/log.ts'),
    "PostHog's project key is meant for the browser",
  );
  assert(
    ids(bearer(posthog('phx'))).includes('hardcoded_bearer'),
    'its personal key is still a token',
  );
}

done();
