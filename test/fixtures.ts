// Test data more than one suite builds on: tokens, pages and site files. Synthetic, all of it.

import { spawnSync } from 'node:child_process';
import type { CoverageEntry } from '../src/core/coverage.js';
import { coverage } from '../src/core/i18n.js';
import type { Finding } from '../src/core/types.js';
import type { SiteFiles } from '../src/http/crawl.js';

/** A one-line `checked` ledger row, for the report tests that only need the list non-empty. */
export const covered = (en: string, es: string): CoverageEntry => ({
  id: 'test_area',
  status: 'checked',
  detail: coverage(en, es),
});

// Synthetic JWTs: header + payload with a controlled role + dummy signature.
export function fakeJwt(role: string): string {
  const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role, iss: 'supabase', ref: 'x'.repeat(20) })}.${'s'.repeat(43)}`;
}

/** A page that does everything right — the baseline that must produce zero findings. */
export function goodHtml(path: string, title: string): string {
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
export const SPA_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Vite + React</title></head>
<body><div id="root"></div><script type="module" crossorigin src="/assets/index-a1b2c3d4.js"></script></body>
</html>`;

export function goodFiles(over: Partial<SiteFiles> = {}): SiteFiles {
  return {
    robotsTxt: 'User-agent: *\nAllow: /\nSitemap: https://x.test/sitemap.xml',
    llmsTxt: '# X\n> Lo que hace el sitio.',
    sitemapXml: '<urlset><url><loc>https://x.test/</loc></url></urlset>',
    faviconOk: true,
    notFound: { status: 404, distinct: true },
    ...over,
  };
}

export const emptyFiles: SiteFiles = {
  robotsTxt: null,
  llmsTxt: null,
  sitemapXml: null,
  faviconOk: false,
  notFound: { status: 200, distinct: false },
};

export const ids = (fs: Finding[]): string[] => fs.map((f) => f.id);

/** git in `cwd`, with an identity of its own so a commit works on a machine that has none. */
export function gitAt(cwd: string, ...args: string[]) {
  return spawnSync('git', ['-C', cwd, '-c', 'user.email=t@t.test', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  });
}
