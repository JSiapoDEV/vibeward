// What one page says about itself, read from its HTML: the signals the website checks
// measure, and the fingerprint of a site an AI generated and nobody revised. Pure — the
// network layer hands over the HTML.

import { coverage } from '../core/i18n.js';
import type { CoverageLine } from '../core/i18n.js';
import type { SiteFiles } from '../http/crawl.js';

/** Window for the <head> signals (title, meta, link, lang, JSON-LD). They live up front. */
const MAX_HTML = 200 * 1024;

/** Window for the body signals (<h1>, <img>, visible text). A guard against OOM, not a scan limit. */
const MAX_DOC = 5 * 1024 * 1024;

/** A page with less visible text than this is an empty shell, not a page. */
export const EMPTY_HTML_CHARS = 200;

/** Uncompressed JS above this is a slow first paint on a phone. */
export const HEAVY_BUNDLE_BYTES = 1_048_576;

/** Signals evaluated by `fingerprintStack`. Fixed so the score reads the same everywhere. */
const FINGERPRINT_TOTAL = 12;

/** Free hosting subdomains — nobody ships a real business on one on purpose. */
const PLATFORM_DOMAINS = [
  'vercel.app',
  'netlify.app',
  'lovable.app',
  'bolt.new',
  'pages.dev',
  'github.io',
  'web.app',
  'firebaseapp.com',
  'replit.app',
  'onrender.com',
  'surge.sh',
];

export interface PageSignals {
  url: string;
  title: string | null;
  metaDescription: string | null;
  canonical: string | null;
  ogTitle: string | null;
  ogImage: string | null;
  lang: string | null;
  h1Count: number;
  jsonLdBlocks: number;
  imgTotal: number;
  imgWithoutAlt: number;
  faviconLink: boolean;
  bodyTextLength: number;
  /**
   * Bytes of inline `<script>` in the document — the JavaScript that never appears as a
   * separate bundle because it is written straight into the HTML. A hand-rolled or heavily
   * inlined app can ship megabytes this way, and it is worse than an external bundle of the
   * same size: it cannot be cached across pages and it blocks the HTML parser until it is
   * fully downloaded. The heavy-payload check counts it alongside the external bundles.
   */
  inlineScriptBytes: number;
}

export interface StackFingerprint {
  host: string;
  platformDomain: string | null;
  framework: string | null;
  clientRendered: boolean;
  /** The signals that fired, in English. `localizeFingerprint` swaps these for `signalsEs`. */
  signals: string[];
  /**
   * The same signals in Spanish, dropped by `localizeFingerprint` once one of the two has
   * been chosen — a report and a payload never carry both.
   */
  signalsEs?: string[];
  score: number;
  total: number;
}

// ---------------------------------------------------------------------------
// HTML parsing — regex on purpose. Bundler output is predictable markup and a
// real parser would be a dependency for no extra signal.
// ---------------------------------------------------------------------------

function clean(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > 0 ? text : null;
}

/** All opening tags of one element, as raw strings, so attributes can be read off them. */
function tagsOf(html: string, name: string): string[] {
  return html.match(new RegExp(`<${name}\\b[^>]*>`, 'gi')) ?? [];
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i'));
  if (!m) return null;
  return m[2] ?? m[3] ?? m[4] ?? '';
}

function stripComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, ' ');
}

/**
 * Drops script, style and noscript bodies. Anything counted from the page body has to run
 * on this: a React bundle inlined in the page is full of `<h1>` and `<img>` inside strings,
 * and counting those turns "this page has no heading" into a lie about a client's site.
 */
function stripInert(html: string): string {
  return html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
}

/**
 * Bytes inside `<script>` tags that have no `src` — the JavaScript inlined into the document
 * rather than loaded as a separate file. A `src`-carrying script has an empty body, so it
 * contributes nothing; a `type="application/ld+json"` block is data, not code, and is skipped.
 */
function inlineScriptBytes(html: string): number {
  let total = 0;
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1] ?? '';
    if (/\bsrc\s*=/i.test(attrs)) continue;
    if (/\btype\s*=\s*["']?[^"'>]*(?:ld\+json|json|importmap)/i.test(attrs)) continue;
    total += Buffer.byteLength(m[2] ?? '', 'utf8');
  }
  return total;
}

/** Visible text: comments, script/style/noscript bodies and every tag removed. */
function visibleTextLength(html: string): number {
  return stripInert(stripComments(html))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim().length;
}

export function parsePage(html: string, url: string): PageSignals {
  // Comments go first: markup left commented out is not markup, and starter templates
  // are full of commented-out meta tags.
  //
  // Two windows, on purpose. `doc` is the cheap one for everything that lives in <head>.
  // Body signals get `full`, because a Next.js RSC payload or an inline critical-CSS block
  // routinely pushes the real <h1> past 200 KB — and reading a page as heading-less because
  // the scanner stopped early is a false accusation in a report someone paid for.
  const full = stripComments(html.slice(0, MAX_DOC));
  const doc = full.slice(0, MAX_HTML);
  const visible = stripInert(full);

  let metaDescription: string | null = null;
  let ogTitle: string | null = null;
  let ogImage: string | null = null;
  for (const tag of tagsOf(doc, 'meta')) {
    const key = (attr(tag, 'name') ?? attr(tag, 'property') ?? '').toLowerCase();
    const content = clean(attr(tag, 'content'));
    if (!key || !content) continue;
    if (key === 'description') metaDescription ??= content;
    else if (key === 'og:title') ogTitle ??= content;
    else if (key === 'og:image') ogImage ??= content;
  }

  let canonical: string | null = null;
  let faviconLink = false;
  for (const tag of tagsOf(doc, 'link')) {
    const rels = (attr(tag, 'rel') ?? '').toLowerCase().split(/\s+/);
    if (rels.includes('canonical')) canonical ??= clean(attr(tag, 'href'));
    if (rels.includes('icon') || rels.includes('apple-touch-icon') || rels.includes('mask-icon')) {
      faviconLink = true;
    }
  }

  const images = tagsOf(visible, 'img');

  return {
    url,
    title: clean(doc.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]),
    metaDescription,
    canonical,
    ogTitle,
    ogImage,
    lang: clean(attr(doc.match(/<html\b[^>]*>/i)?.[0] ?? '', 'lang')),
    h1Count: (visible.match(/<h1(?:\s[^>]*)?>/gi) ?? []).length,
    // Read off `doc` and not `visible`: this is the one signal carried BY a <script> tag.
    jsonLdBlocks: tagsOf(doc, 'script').filter((t) =>
      (attr(t, 'type') ?? '').toLowerCase().includes('ld+json'),
    ).length,
    imgTotal: images.length,
    // `alt=""` is the deliberate "decorative image" marker, so only a missing attribute counts.
    imgWithoutAlt: images.filter((t) => attr(t, 'alt') === null).length,
    faviconLink,
    bodyTextLength: visibleTextLength(full),
    // Measured from the whole document, not the size-capped `full`: the point of this signal
    // is a payload big enough to be a problem, so it must not be capped away.
    inlineScriptBytes: inlineScriptBytes(html),
  };
}

// ---------------------------------------------------------------------------
// Stack fingerprint
// ---------------------------------------------------------------------------

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function detectFramework(html: string): string | null {
  if (/\/_next\//.test(html)) return 'Next.js';
  if (/__NUXT__|\/_nuxt\//.test(html)) return 'Nuxt';
  if (/__sveltekit|\/_app\/immutable\//i.test(html)) return 'SvelteKit';
  if (/___gatsby|\/page-data\/|gatsby-chunk-mapping/i.test(html)) return 'Gatsby';
  if (/astro-island|data-astro/i.test(html)) return 'Astro';
  if (/\/static\/js\/main\.[0-9a-f]{6,}\.js/i.test(html)) return 'Create React App';

  const viteEntry = /\/assets\/index-[A-Za-z0-9_-]{6,}\.js/.test(html);
  const moduleScript = tagsOf(html, 'script').some(
    (t) => /module/i.test(attr(t, 'type') ?? '') && /\bcrossorigin\b/i.test(t),
  );
  if (viteEntry || moduleScript) {
    return /id=["']root["']|data-reactroot|__REACT_DEVTOOLS/.test(html) ? 'Vite + React' : 'Vite';
  }
  return null;
}

/**
 * Scores how much this looks like "generated by an AI and published without a second pass".
 * `files` is optional because two of the twelve signals (sitemap.xml, llms.txt) cannot be
 * seen in the HTML; when it is absent those two are simply never counted against the site —
 * an undercount is honest, guessing them from markup would not be.
 */
export function fingerprintStack(
  homeHtml: string,
  homeUrl: string,
  jsBytes: number,
  files: SiteFiles | null = null,
): StackFingerprint {
  // parsePage gets the whole document and picks its own windows; pre-truncating here would
  // hand it a body that stops at 200 KB and make `clientRendered` fire on a full page.
  const page = parsePage(homeHtml, homeUrl);
  const doc = stripComments(homeHtml.slice(0, MAX_HTML));
  const host = hostOf(homeUrl);
  const platformDomain = PLATFORM_DOMAINS.find((d) => host === d || host.endsWith(`.${d}`)) ?? null;
  const hasScriptSrc = tagsOf(doc, 'script').some((t) => attr(t, 'src') !== null);
  const clientRendered = page.bodyTextLength < EMPTY_HTML_CHARS && hasScriptSrc;

  const found: CoverageLine[] = [];
  const signal = (on: boolean, en: string, es: string): void => {
    if (on) found.push(coverage(en, es));
  };

  signal(
    Boolean(platformDomain),
    `Still on the default *.${platformDomain} domain`,
    `Todavía en el dominio *.${platformDomain} por defecto`,
  );
  signal(
    clientRendered,
    'HTML carries no content — JavaScript renders everything',
    'El HTML no trae contenido — JavaScript lo renderiza todo',
  );
  signal(!page.title, 'No <title>', 'Sin <title>');
  signal(!page.metaDescription, 'No meta description', 'Sin meta description');
  signal(!page.ogTitle && !page.ogImage, 'No Open Graph tags', 'Sin etiquetas Open Graph');
  signal(!page.canonical, 'No canonical URL', 'Sin URL canónica');
  signal(page.jsonLdBlocks === 0, 'No structured data', 'Sin datos estructurados');
  signal(Boolean(files && !files.sitemapXml), 'No sitemap.xml', 'Sin sitemap.xml');
  signal(!page.faviconLink && !(files?.faviconOk ?? false), 'No favicon', 'Sin favicon');
  signal(!page.lang, 'No lang on <html>', 'Sin lang en <html>');
  signal(Boolean(files && !files.llmsTxt), 'No llms.txt', 'Sin llms.txt');
  signal(
    jsBytes > HEAVY_BUNDLE_BYTES,
    `JavaScript over 1 MB (${formatBytes(jsBytes)})`,
    `JavaScript por encima de 1 MB (${formatBytes(jsBytes)})`,
  );

  return {
    host,
    platformDomain,
    framework: detectFramework(doc),
    clientRendered,
    signals: found.map((l) => l.en),
    signalsEs: found.map((l) => l.es),
    score: found.length,
    total: FINGERPRINT_TOTAL,
  };
}

/** A byte count the way a person reads it: `1.2 MB`, `340 KB`. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
