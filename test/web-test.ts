// Website quality and AI visibility: parsing, the fingerprint, robots.txt and the checks.
// Synthetic data only: no real secrets, and nothing external is touched.

import { buildReport } from '../src/reporters/markdown.js';
import { toSarif } from '../src/reporters/sarif.js';
import { checkWeb, webChecksNotEvaluated } from '../src/checks/web.js';
import { fingerprintStack, parsePage } from '../src/checks/page.js';
import { analyzeRobots, robotsBlocksAI } from '../src/checks/robots.js';
import { WEB_CHECKS } from '../src/core/web-checks.js';
import {
  normalizePageUrl,
  discoverInternalLinks,
  parseSitemapUrls,
  discoverAssets,
  looksLikeSamePage,
} from '../src/http/crawl.js';
import type { Finding } from '../src/core/types.js';
import { assert, done } from './harness.js';
import { covered, goodHtml, SPA_HTML, goodFiles, emptyFiles, ids } from './fixtures.js';

console.log('\n1. Website — HTML parsing');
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

console.log('\n2. Website — vibe-coded fingerprint');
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

console.log('\n3. Website — robots.txt blocking AI crawlers');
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

console.log('\n4. Website — findings and aggregation');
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

console.log('\n5. Website — crawl parsing (pure, no network)');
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

console.log('\n6. Isolation — website findings never gate security');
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

console.log('\n7. Regressions caught by the adversarial review');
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

console.log('\n8. Website — a vendor-managed robots.txt is not the file in the repo');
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

console.log('\n9. Website — a check with nothing to measure is not a check that passed');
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

done();
