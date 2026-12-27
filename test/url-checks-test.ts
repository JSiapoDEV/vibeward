// What a URL scan reads from the first response: headers, source maps, transport, cookies.
// Synthetic data only: no real secrets. The transport section binds loopback listeners of its
// own, the sign-in wall section one on every interface, and both reach them only through
// loopback: nothing else is requested.

import { checkHeaders } from '../src/checks/headers.js';
import { resolveSourceMapUrl, sourceMapFinding } from '../src/checks/sourcemaps.js';
import { checkPlainHttp, followPlainHttp } from '../src/checks/transport.js';
import { checkCookies, checkMixedContent } from '../src/checks/browser.js';
import { contrastTrustCenter, parseTrustCenter } from '../src/checks/trust.js';
import { sameSite, signInWall } from '../src/http/crawl.js';
import type { Finding } from '../src/core/types.js';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { assert, done } from './harness.js';

console.log('\n1. Security headers');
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

console.log('\n2. Source map exposure (black-box, from the URL)');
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

console.log('\n3. Transport — the plain-HTTP twin of an HTTPS target');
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

console.log('\n4. Cookies, mixed content and the Lovable Trust center');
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

console.log('\n5. The page that loaded belongs to the site asked about');
{
  assert(sameSite('https://app.test', 'https://app.test/home'), 'the same host is the same site');
  assert(sameSite('http://app.test', 'https://app.test/'), 'moving to HTTPS keeps the site');
  assert(sameSite('https://app.test', 'https://www.app.test/'), 'adding www keeps the site');
  assert(sameSite('https://www.app.test', 'https://app.test/'), 'dropping www keeps the site');
  assert(
    sameSite('https://app.test', 'https://login.app.test/'),
    'a sign-in page on a subdomain is still the site',
  );
  assert(
    !sameSite('https://my-app.vercel.app', 'https://vercel.com/login?next=%2Fsso-api'),
    "Vercel's deployment protection sends visitors to another site",
  );
  assert(
    !sameSite('https://my-app.pages.dev', 'https://team.cloudflareaccess.com/cdn-cgi/access/login'),
    'so does Cloudflare Access',
  );
  assert(
    !sameSite('https://my-app.vercel.app', 'https://other-app.vercel.app/'),
    'two deployments on the same platform are two sites',
  );
  assert(!sameSite('https://app.test', 'https://notapp.test/'), 'a suffix is not a subdomain');
  assert(sameSite('https://app.test', 'not a url'), 'nothing to compare, nothing to stop');

  const vercelLogin =
    'https://vercel.com/login?next=%2Fsso-api%3Furl%3Dhttps%253A%252F%252Fmy-app.vercel.app%252F';
  assert(
    signInWall('https://my-app.vercel.app', vercelLogin),
    "Vercel's protection is a sign-in wall",
  );
  assert(
    signInWall(
      'https://app.example.com',
      'https://team.cloudflareaccess.com/cdn-cgi/access/login/app.example.com?kid=1',
    ),
    'so is Cloudflare Access',
  );
  assert(
    signInWall(
      'https://app.test',
      'https://tenant.idp.test/authorize?redirect_uri=https%3A%2F%2Fapp.test%2Fcallback',
    ),
    'and an identity provider that will send the visitor back',
  );
  assert(
    !signInWall('https://my-app.vercel.app', 'https://my-app.com/'),
    'a deployment that moved to its own domain is not a wall: it is scanned there',
  );
  assert(
    !signInWall('https://app.test', 'https://notapp.test/en/'),
    'the new host containing the old name is not a way back',
  );
  // A wall needs both signs. The app's own sign-in page on its new domain is the app.
  for (const [from, to] of [
    ['https://my-app.vercel.app', 'https://my-app.com/login'],
    ['https://my-app.lovable.app', 'https://my-app.com/auth'],
    ['http://203.0.113.7', 'https://my-app.com/sign-in'],
  ] as const) {
    assert(!signInWall(from, to), `${from} → ${to} is the app's own sign-in page: scanned`);
  }
  for (const [from, to] of [
    ['https://oldbrand.com', 'https://newbrand.io/?utm_source=oldbrand.com'],
    ['https://my-app.vercel.app', 'https://my-app.com/?ref=my-app.vercel.app'],
  ] as const) {
    assert(!signInWall(from, to), `${from} → ${to} names where it came from, but is no sign-in`);
  }

  // The real CLI against a server we control. 127.0.0.1 and localhost are two hosts, so a
  // redirect from one to the other is a redirect to another site.
  const server = createServer((req, res) => {
    const port = (server.address() as AddressInfo).port;
    const fromIp = (req.headers.host ?? '').startsWith('127.0.0.1');
    const back = encodeURIComponent(`http://127.0.0.1:${port}/`);
    if (fromIp && req.url === '/') {
      res.writeHead(302, { Location: `http://localhost:${port}/login?next=${back}` }).end();
    } else if (fromIp && req.url === '/moved') {
      res.writeHead(302, { Location: `http://localhost:${port}/login` }).end();
    } else {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<html><body>sign in</body></html>');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as AddressInfo).port;
  const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
  const cwd = mkdtempSync(join(tmpdir(), 'vibeward-wall-'));
  const scan = (url: string) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        ['--import', import.meta.resolve('tsx'), cli, url, '--passive', '--stdout'],
        { cwd, env: { ...process.env, CI: '', GITHUB_ACTIONS: '' } },
      );
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      child.on('close', (code) => resolve({ code, out }));
    });
  try {
    const wall = await scan(`http://127.0.0.1:${port}/`);
    assert(
      wall.code === 1 && /sign-in page on another site/.test(wall.out),
      'a sign-in wall on another site stops the scan, exit 1, and says why',
    );
    const moved = await scan(`http://127.0.0.1:${port}/moved`);
    assert(
      moved.code !== 1 && /"target"/.test(moved.out),
      "the app's own sign-in page on another host is scanned",
    );
  } finally {
    server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}

done();
