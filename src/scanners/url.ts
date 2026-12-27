// The black-box scan: a live URL, from the outside.
//
// It runs in phases, in this order, each one adding to the same `UrlScan`:
//
//   1. the first response — headers, cookies, mixed content, the plain-HTTP address
//   2. the code the page ships — its HTML and every bundle it loads, for secrets and for the
//      backend config the probes need
//   3. the website — a crawl for quality, AI visibility and the secrets of other pages
//   4. the backends — Supabase and Firebase, read only with permission and never in --passive
//   5. the report
//
// Everything before phase 4 is what a visitor's browser already does.

import { buildPending } from '../reporters/pending.js';
import { builderFromHost } from '../checks/review-signals.js';
import { fetchText } from '../http/client.js';
import type { FetchResult } from '../http/client.js';
import { discoverScripts, discoverChunksFromBundle } from '../http/discovery.js';
import { crawlSite, sameSite, signInWall } from '../http/crawl.js';
import {
  scanText,
  scanCrawledPages,
  extractSupabaseConfig,
  mergeRepeatedSecrets,
} from '../checks/secrets.js';
import { checkSourceMap } from '../checks/sourcemaps.js';
import { checkHeaders } from '../checks/headers.js';
import { checkPlainHttp } from '../checks/transport.js';
import { checkCookies, checkMixedContent } from '../checks/browser.js';
import { contrastTrustCenter, parseTrustCenter, type TrustCenter } from '../checks/trust.js';
import { checkWeb, webChecksNotEvaluated } from '../checks/web.js';
import { fingerprintStack, parsePage } from '../checks/page.js';
import type { StackFingerprint } from '../checks/page.js';
import { readConsoleErrors } from '../checks/console.js';
import {
  probeRLS,
  rlsFindings,
  checkGraphqlIntrospection,
  fetchAuthSettings,
  authSettingsFindings,
  rpcFindings,
} from '../checks/supabase.js';
import type { RlsResult } from '../checks/supabase.js';
import { extractFirebaseConfig, checkFirebase, firebaseTarget } from '../checks/firebase.js';
import { hasFileInput } from '../checks/uploads.js';
import type { FirebaseConfig } from '../checks/firebase.js';
import { finish } from '../reporters/output.js';
import { loadSupabaseExport } from './supabase-export.js';
import { applySuppressions, loadConfig, notApplicableChecks } from '../core/config.js';
import type { ConfigLoad } from '../core/config.js';
import { C, confirm, log, write, normalizeUrl } from '../core/terminal.js';
import { AREA, ledger } from '../core/coverage.js';
import type { CoverageLedger } from '../core/coverage.js';
import type { CoverageLine } from '../core/i18n.js';
import type { Args } from '../core/args.js';
import type { Finding, SuppressedFinding, SupabaseConfig, VibewardConfig } from '../core/types.js';

const MAX_BUNDLES = 40;

/** Source maps are looked for in the first bundles only: one found is enough to report. */
const SOURCE_MAP_BUNDLES = 12;

/** Imports are followed out of the first bundles only; later ones are reached, not expanded. */
const EXPANDED_BUNDLES = 11;

/** What one URL scan has learned so far. Every phase reads it and adds to it. */
interface UrlScan {
  target: string;
  args: Args;
  mainPage: FetchResult;
  /** Where the target landed after redirects; relative URLs resolve against it. */
  pageUrl: string;
  findings: Finding[];
  cov: CoverageLedger;
  /** Mixed content by kind: a script tag in a shared layout is one problem, not one per page. */
  mixed: Map<string, Finding>;
  /** Taken from the first asset that carries one: the HTML, a bundle or a crawled page. */
  supabaseCfg: SupabaseConfig | null;
  firebaseCfg: FirebaseConfig | null;
  fileInputSeen: boolean;
  /** Bytes of external JavaScript, for the weight check and the fingerprint. */
  jsBytes: number;
  confirmProbe: ProbeConsent;
}

/** What the website phase hands the report. */
interface WebsiteResult {
  fingerprint: StackFingerprint | null;
  consoleChecked: boolean | undefined;
  suppressed: SuppressedFinding[];
  notEvaluated: Map<string, CoverageLine>;
}

type ProbeConsent = (service: string, endpoint: string) => Promise<boolean>;

/** Black-box: scan a live URL from the outside. Returns the exit code. */
export async function runUrlScan(rawTarget: string, args: Args): Promise<number> {
  const target = normalizeUrl(rawTarget);

  if (args.passive) {
    log(
      `\n${C.gray}Passive scan of ${C.cyan}${target}${C.reset}${C.gray} — reading public assets only, no data access.${C.reset}\n`,
    );
  }

  const mainPage = await fetchMainPage(target);
  if (!mainPage) return 1;
  const scan: UrlScan = {
    target,
    args,
    mainPage,
    pageUrl: mainPage.finalUrl ?? target,
    findings: [],
    cov: ledger(),
    mixed: new Map(),
    supabaseCfg: args.supabaseUrl
      ? { projectUrl: normalizeUrl(args.supabaseUrl), anonKey: args.anonKey ?? null }
      : null,
    firebaseCfg: extractFirebaseConfig(mainPage.body),
    fileInputSeen: hasFileInput(mainPage.body),
    jsBytes: 0,
    confirmProbe: askBeforeProbing(args),
  };

  // 1. The first response.
  checkFirstResponse(scan);
  await checkTransport(scan);
  const trustCenter = await readTrustCenter(scan.pageUrl);

  // 2. The code the page ships.
  await scanShippedCode(scan);

  // 3. The website.
  const loaded = args.noWeb ? null : loadConfig(args.config);
  if (loaded?.path) log(`${C.gray}▸ Using ${loaded.path}${C.reset}`);
  // Also when no file was read: a --config that names a missing file is said, not swallowed.
  for (const w of loaded?.warnings ?? []) log(`${C.yellow}  ⚠ vibeward.json: ${w}${C.reset}`);
  const website = args.noWeb ? skipWebsite(scan) : await checkWebsite(scan, loaded?.config ?? {});

  // 4. The backends. Active probes access the app's backend (row reads, writes,
  // introspection). Passive mode skips all of them, reading only public assets — safe without
  // the owner's permission.
  if (args.passive) {
    log(
      `${C.gray}▸ Passive mode: skipping RLS/GraphQL/Firebase probes (public assets only).${C.reset}`,
    );
  }
  const rls = await probeSupabase(scan);
  await probeFirebase(scan);
  noteUploads(scan);
  if (args.supabaseJson) {
    scan.findings.push(...loadSupabaseExport(args.supabaseJson));
    scan.cov.checked(
      AREA.supabaseExport,
      'Live Supabase audit export (--supabase)',
      'Export de auditoría de Supabase (--supabase)',
    );
  }

  // 5. The report.
  return report(scan, { rls, trustCenter, website, loaded });
}

/**
 * The authorization question, asked at the moment the scan stops being a browser.
 *
 * It used to be a banner at the top of the run, in front of everything. That put it in
 * front of nothing: fetching the page, its bundles, the crawl, robots.txt and the
 * plain-HTTP twin are requests a visitor's browser already makes, and on a site whose
 * bundles carry no backend config the whole scan completed without ever reaching a probe.
 * The prompt was asking permission to behave like a visitor, which taught everyone who saw
 * it to type `y` without reading — the exact opposite of what a confirmation is for.
 *
 * Below this line the scan does something a visitor never does: it enumerates tables and
 * reads rows out of somebody's data API. That is worth stopping for, and stopping here
 * means the question can name the service and the URL it is about to touch.
 *
 * Declining skips the probes and keeps the report. Everything above already ran, and
 * throwing away a finished scan would only teach the same reflex from the other side.
 *
 * The answer is asked once and remembered for every backend after it.
 */
function askBeforeProbing(args: Args): ProbeConsent {
  let probeOk: boolean | null = null;
  return async (service, endpoint) => {
    if (probeOk !== null) return probeOk;

    log(`\n${C.yellow}${C.bold}⚠  ${service} detected — the next step reads live data.${C.reset}`);
    log(`${C.dim}About to probe:${C.reset} ${C.cyan}${endpoint}${C.reset}`);
    log(
      `${C.dim}Everything so far was public assets, the way a browser reads them. This is not.${C.reset}`,
    );
    if (args.writeTest) {
      log(
        `${C.yellow}--write-test: a non-mutating write probe (empty insert) will run on exposed tables.${C.reset}`,
      );
    }

    if (args.yes) {
      probeOk = true;
      log('');
      return true;
    }
    log('');
    probeOk = await confirm(`Do you have authorization to probe it? (y/n) `);
    log('');
    if (!probeOk) {
      log(`${C.yellow}Skipping the backend probes. The rest of the report stands.${C.reset}`);
    }
    // The decline is recorded by the caller, against the areas it actually cost. Recording it
    // here would file one prose line for a prompt that gates two different backends.
    return probeOk;
  };
}

/** The target's first response, or null when it cannot be reached: then there is nothing to scan. */
async function fetchMainPage(target: string): Promise<FetchResult | null> {
  write(`${C.gray}▸ Fetching main page…${C.reset}`);
  const mainPage = await fetchText(target);
  if (!mainPage.ok) {
    log(
      `\n${C.red}Could not reach ${target} (status ${mainPage.status}${mainPage.error ? `: ${mainPage.error}` : ''}).${C.reset}`,
    );
    return null;
  }
  // Every phase after this one reads the page that loaded. A site that moved to its own domain
  // is still the app; another site's sign-in page would be scanned, and reported, under this
  // site's name.
  const landed = mainPage.finalUrl ?? target;
  const elsewhere = !sameSite(target, landed);
  const { origin, pathname } = new URL(landed);
  if (elsewhere && signInWall(target, landed)) {
    log(` ${C.yellow}redirected${C.reset}`);
    log(
      `\n${C.red}${target} sends visitors to a sign-in page on another site, ${origin}${pathname}. There is nothing of this site to scan.${C.reset}`,
    );
    log(
      `${C.gray}A protected deployment shows its app only to people who sign in, and vibeward sees what a visitor sees.${C.reset}`,
    );
    // The same two signs come from an app that sends its visitors to its own sign-in page on
    // its own domain with a full return address (`?next=https://my-app.vercel.app/`).
    log(
      `${C.gray}If that sign-in page is the app's own, scan it where it is: vibeward ${origin}${C.reset}`,
    );
    return null;
  }
  const moved = elsewhere ? `, moved to ${origin}${pathname}` : '';
  log(` ${C.green}ok${C.reset} (${mainPage.status})${moved}`);
  return mainPage;
}

/** Security headers, session cookies and mixed content on the response a visitor gets first. */
function checkFirstResponse(scan: UrlScan): void {
  const { mainPage, pageUrl, findings, cov } = scan;
  cov.checked(
    AREA.httpHeaders,
    'HTTP security headers (CSP, HSTS, X-Frame-Options, X-Content-Type-Options)',
    'Cabeceras de seguridad HTTP (CSP, HSTS, X-Frame-Options, X-Content-Type-Options)',
  );
  findings.push(...checkHeaders(mainPage.headers));

  findings.push(...checkCookies(mainPage.headers, pageUrl));
  cov.checked(
    AREA.cookies,
    'Session cookies on the first, signed-out response (Secure, HttpOnly) — cookies set after login are not seen by a scan that never logs in',
    'Cookies de sesión en la primera respuesta, sin iniciar sesión (Secure, HttpOnly) — las que se crean tras el login no las ve un escaneo que nunca inicia sesión',
  );
  for (const f of checkMixedContent(mainPage.body, pageUrl)) scan.mixed.set(f.id, f);
}

/**
 * One GET to the plain-HTTP twin of the target — the same request a visitor makes by typing
 * the domain — so it runs in passive mode too. It reads nothing private.
 */
async function checkTransport(scan: UrlScan): Promise<void> {
  write(`${C.gray}▸ Checking the plain-HTTP address…${C.reset}`);
  const plainHttp = await checkPlainHttp(scan.target);
  log(
    plainHttp
      ? ` ${C.yellow}served over HTTP${C.reset}`
      : ` ${C.green}ok${C.reset} (redirects to HTTPS or refuses)`,
  );
  scan.cov.checked(
    AREA.transport,
    'HTTP→HTTPS redirect (whether the site answers on plain http://)',
    'Redirección HTTP→HTTPS (si el sitio responde en http:// plano)',
  );
  if (plainHttp) scan.findings.push(plainHttp);
}

/**
 * Lovable's Trust center, when the app publishes one. A public path on the target, read once,
 * set beside this scan's own results in the report — never turned into a finding.
 */
async function readTrustCenter(pageUrl: string): Promise<TrustCenter | null> {
  if (!URL.canParse(pageUrl)) return null;
  const origin = new URL(pageUrl).origin;
  const trust = await fetchText(`${origin}/.well-known/trust.json`);
  const trustCenter = trust.ok && trust.body ? parseTrustCenter(trust.body, origin) : null;
  if (trustCenter) {
    log(
      `${C.gray}▸ Lovable Trust center: ${trustCenter.controls.length} published check(s)${C.reset}`,
    );
  }
  return trustCenter;
}

/**
 * The HTML and every bundle it loads, followed into the chunks the first bundles import, up
 * to MAX_BUNDLES: secrets, source maps, and the backend config the probes need later.
 */
async function scanShippedCode(scan: UrlScan): Promise<void> {
  const { mainPage, pageUrl, target, findings, cov } = scan;
  const scriptUrls = discoverScripts(mainPage.body, pageUrl);
  log(`${C.gray}▸ ${scriptUrls.length} script(s) found in the HTML${C.reset}`);
  findings.push(...scanText(mainPage.body, target));

  const scannedBundles = new Set<string>();
  const chunkQueue = [...scriptUrls];
  let count = 0;
  let sourceMapFound = false;
  while (chunkQueue.length && count < MAX_BUNDLES) {
    const url = chunkQueue.shift()!;
    if (scannedBundles.has(url)) continue;
    scannedBundles.add(url);
    count++;

    write(`${C.gray}▸ [${count}] scanning ${url.slice(0, 70)}…${C.reset}\r`);
    const bundle = await fetchText(url);
    if (!bundle.ok || !bundle.body) continue;

    scan.jsBytes += Buffer.byteLength(bundle.body, 'utf8');
    findings.push(...scanText(bundle.body, url));
    learnFrom(scan, bundle.body);

    if (!sourceMapFound && count <= SOURCE_MAP_BUNDLES) {
      const sm = await checkSourceMap(url, bundle.body);
      if (sm) {
        findings.push(sm);
        sourceMapFound = true;
      }
    }

    if (count <= EXPANDED_BUNDLES) {
      for (const m of discoverChunksFromBundle(bundle.body, url)) {
        if (!scannedBundles.has(m)) chunkQueue.push(m);
      }
    }
  }
  write(`${' '.repeat(90)}\r`);
  log(`${C.gray}▸ ${scannedBundles.size} bundle(s) scanned${C.reset}`);
  cov.checked(
    AREA.bundleSecrets,
    `Exposed secrets/credentials in ${scannedBundles.size} JavaScript bundle(s)`,
    `Secretos y credenciales expuestos en ${scannedBundles.size} bundle(s) de JavaScript`,
  );
  // The queue stops at MAX_BUNDLES, so a large app can have code this scan never fetched.
  // Silence there would read as "no secrets in the bundles" rather than "not all of them".
  if (chunkQueue.length > 0) {
    cov.notEvaluated(
      AREA.bundleSecrets,
      `${chunkQueue.length} further bundle(s) were left unread — the scan stops at ${MAX_BUNDLES}`,
      `Quedaron ${chunkQueue.length} bundle(s) sin leer — el escaneo se detiene en ${MAX_BUNDLES}`,
    );
  }
  cov.checked(
    AREA.sourceMaps,
    'Exposed source maps (original source code downloadable from the URL)',
    'Source maps expuestos (código fuente original descargable desde la URL)',
  );
}

/** Keeps the first Supabase and Firebase config, and notes a file input, found in `text`. */
function learnFrom(scan: UrlScan, text: string): void {
  if (!scan.supabaseCfg) scan.supabaseCfg = extractSupabaseConfig(text);
  if (!scan.firebaseCfg) scan.firebaseCfg = extractFirebaseConfig(text);
  if (!scan.fileInputSeen) scan.fileInputSeen = hasFileInput(text);
}

/**
 * Website quality, AI visibility and the vibe-coded fingerprint. These are public GETs —
 * exactly what a browser does — so they run in passive mode too. They never gate the exit
 * code; they live in their own report section.
 */
async function checkWebsite(scan: UrlScan, cfg: VibewardConfig): Promise<WebsiteResult> {
  const { target, pageUrl, mainPage, findings, cov } = scan;
  write(`${C.gray}▸ Crawling the site (pages, robots.txt, sitemap, llms.txt, 404)…${C.reset}`);
  const crawl = await crawlSite(pageUrl, mainPage.body);
  log(` ${C.green}done${C.reset} (${crawl.pages.length} page(s))`);

  const consoleErrors = await readConsoleErrors(pageUrl);
  const consoleChecked = consoleErrors !== null;
  log(
    consoleChecked
      ? `${C.gray}▸ Browser console: ${consoleErrors!.length} error(s)${C.reset}`
      : `${C.gray}▸ Browser console skipped (Playwright not installed)${C.reset}`,
  );

  // Secrets in the inline scripts of a secondary page: the home page and the external
  // bundles are scanned above, but a crawled page was only ever mined for meta tags — so on
  // a site whose marketing lives on `/` and whose application lives on `app.html`, the code
  // went unscanned. See scanCrawledPages for the dedup semantics.
  findings.push(...scanCrawledPages(crawl.pages, [target, pageUrl], findings));
  for (const page of crawl.pages) {
    for (const f of checkMixedContent(page.html, page.url))
      if (!scan.mixed.has(f.id)) scan.mixed.set(f.id, f);
  }
  // A secondary page can carry the backend config the home page does not — pick it up so the
  // (authorized) full scan has a target to probe.
  for (const page of crawl.pages) learnFrom(scan, page.html);

  const pages = crawl.pages.map((p) => parsePage(p.html, p.url));
  const fingerprint = fingerprintStack(mainPage.body, pageUrl, scan.jsBytes, crawl.files);
  const web = checkWeb({
    pages,
    files: crawl.files,
    brokenAssets: crawl.brokenAssets,
    jsBytes: scan.jsBytes,
    consoleErrors,
    intent: cfg.intent,
    notApplicable: notApplicableChecks(cfg),
  });
  // What this crawl had no way to judge, measured from the crawl itself: one page cannot
  // have duplicate titles, and a page with no images cannot be missing alt text.
  const notEvaluated = webChecksNotEvaluated({
    pages,
    assetsChecked: crawl.assetsChecked,
    notFoundRedirect: crawl.files.notFound.redirectedTo,
  });
  const { kept, suppressed } = applySuppressions(web, cfg);
  findings.push(...kept);
  if (suppressed.length > 0) {
    log(
      `${C.yellow}▸ ${suppressed.length} website finding(s) suppressed by vibeward.json${C.reset}`,
    );
  }
  cov.checked(
    AREA.websiteQuality,
    `Website quality & AI visibility across ${crawl.pages.length} page(s) — metadata, headings, ` +
      `structured data, robots.txt/llms.txt/sitemap, 404 page, broken assets, JS weight`,
    `Calidad del sitio y visibilidad ante las IA en ${crawl.pages.length} página(s) — metadatos, ` +
      `encabezados, datos estructurados, robots.txt/llms.txt/sitemap, página 404, recursos rotos, peso del JS`,
  );
  cov.checked(
    AREA.pageSecrets,
    `Inline scripts of ${crawl.pages.length} crawled page(s), for secrets the home page does not carry`,
    `Scripts en línea de ${crawl.pages.length} página(s) rastreada(s), por secretos que no lleva la portada`,
  );
  return { fingerprint, consoleChecked, suppressed, notEvaluated };
}

/**
 * `--no-web` turns off the crawl, and the crawl is what reaches every page past the home
 * page. Skipping the website checks is the flag's advertised effect; taking the secret scan
 * of those pages with it is not, so it is recorded rather than assumed understood.
 */
function skipWebsite(scan: UrlScan): WebsiteResult {
  scan.cov.notEvaluated(
    AREA.websiteQuality,
    '--no-web: the website quality and AI-visibility checks were not run',
    '--no-web: no se ejecutaron las comprobaciones de calidad del sitio ni de visibilidad ante las IA',
  );
  scan.cov.notEvaluated(
    AREA.pageSecrets,
    '--no-web: no pages beyond the home page were crawled, so their inline scripts went unscanned',
    '--no-web: no se rastreó ninguna página más allá de la portada, así que sus scripts en línea quedaron sin analizar',
  );
  return {
    fingerprint: null,
    consoleChecked: undefined,
    suppressed: [],
    notEvaluated: new Map(),
  };
}

/**
 * Row-Level Security, the sign-up settings and GraphQL introspection of a Supabase project
 * found in the assets.
 *
 * Every path out of here writes a coverage row. A backend that was detected and not probed is
 * the single most consequential thing this scan can fail to say: the report that omits it is
 * the report someone reads as "my Supabase is fine".
 */
async function probeSupabase(scan: UrlScan): Promise<RlsResult | null> {
  const { args, cov, supabaseCfg } = scan;
  const skipped = (en: string, es: string): null => {
    cov.notEvaluated(AREA.supabaseRls, en, es);
    cov.notEvaluated(AREA.supabaseGraphql, en, es);
    cov.notEvaluated(AREA.supabaseAuth, en, es);
    return null;
  };

  if (!supabaseCfg?.projectUrl || !supabaseCfg.anonKey) {
    // No backend to probe, so nothing was missed. This is the one branch that may claim
    // `not_applicable`, and only because the assets were read and carried no config.
    const reason = [
      'no Supabase project URL and public key were found in the served assets',
      'no se encontró una URL de proyecto de Supabase con clave pública en los recursos servidos',
    ] as const;
    cov.notApplicable(AREA.supabaseRls, ...reason);
    cov.notApplicable(AREA.supabaseGraphql, ...reason);
    cov.notApplicable(AREA.supabaseAuth, ...reason);
    if (!args.passive && !args.noRls) {
      log(`${C.gray}▸ No Supabase key detected. Skipping RLS/GraphQL probe.${C.reset}`);
    }
    return null;
  }
  if (args.noRls) {
    return skipped(
      '--no-rls: a Supabase backend was detected and its Row-Level Security was never tested',
      '--no-rls: se detectó un backend de Supabase y nunca se comprobó su Row-Level Security',
    );
  }
  if (args.passive) {
    return skipped(
      '--passive: a Supabase backend was detected and its data API was never read',
      '--passive: se detectó un backend de Supabase y nunca se leyó su API de datos',
    );
  }
  const { projectUrl, anonKey } = supabaseCfg;
  if (!(await scan.confirmProbe('Supabase', `${projectUrl}/rest/v1/`))) {
    return skipped(
      'backend probes declined at the prompt — Supabase was detected but never tested',
      'sondas al backend rechazadas en el prompt — se detectó Supabase pero no se probó',
    );
  }

  write(`${C.gray}▸ Enumerating tables & probing Row Level Security…${C.reset}`);
  const rls = await probeRLS(projectUrl, anonKey, { writeTest: args.writeTest });
  log(` ${C.green}done${C.reset} (${rls.enumerated} enumerated, ${rls.probed} probed)`);
  cov.checked(
    AREA.supabaseRls,
    `Supabase RLS — ${rls.probed} tables probed (${rls.enumerated} enumerated live)${args.writeTest ? ', write access tested' : ''}`,
    `RLS de Supabase — ${rls.probed} tablas probadas (${rls.enumerated} enumeradas en vivo)${args.writeTest ? ', acceso de escritura comprobado' : ''}`,
  );
  // Enumeration is best-effort: when the project does not serve a table list, the probe
  // falls back to a list of common names. Tables outside it were never asked about, and a
  // reader has to know the sweep was a guess before drawing anything from a clean result.
  if (rls.enumerated === 0) {
    cov.notEvaluated(
      AREA.supabaseRls,
      `the project did not expose a table list — only ${rls.probed} common table names were tried, so any table outside that list is untested`,
      `el proyecto no expuso una lista de tablas — solo se probaron ${rls.probed} nombres habituales, así que cualquier tabla fuera de esa lista queda sin comprobar`,
    );
  }
  scan.findings.push(...rlsFindings(rls));
  scan.findings.push(...rpcFindings(rls.rpcs ?? [], projectUrl));

  await readSignUpSettings(scan, projectUrl, anonKey);

  write(`${C.gray}▸ Checking GraphQL introspection…${C.reset}`);
  const gql = await checkGraphqlIntrospection(projectUrl, anonKey);
  log(` ${C.green}done${C.reset}`);
  cov.checked(
    AREA.supabaseGraphql,
    'Supabase GraphQL introspection exposure',
    'Exposición de la introspección GraphQL de Supabase',
  );
  if (gql) scan.findings.push(gql);
  return rls;
}

/**
 * Who can become `authenticated`. Behind the same consent as the table reads: it is a request
 * to the backend, even though the answer is public by design.
 */
async function readSignUpSettings(
  scan: UrlScan,
  projectUrl: string,
  anonKey: string,
): Promise<void> {
  write(`${C.gray}▸ Reading the sign-up settings…${C.reset}`);
  const auth = await fetchAuthSettings(projectUrl, anonKey);
  log(auth ? ` ${C.green}done${C.reset}` : ` ${C.yellow}not served${C.reset}`);
  if (auth) {
    scan.findings.push(...authSettingsFindings(auth, projectUrl));
    scan.cov.checked(
      AREA.supabaseAuth,
      'Supabase sign-up settings — open sign-ups, unverified sign-ups, anonymous sign-ins',
      'Configuración de registro de Supabase — registro abierto, registros sin verificar, inicios anónimos',
    );
  } else {
    scan.cov.notEvaluated(
      AREA.supabaseAuth,
      'the project did not answer /auth/v1/settings, so who can sign up was not read',
      'el proyecto no respondió /auth/v1/settings, así que no se leyó quién puede registrarse',
    );
  }
}

/** The Realtime Database and the Storage bucket of a Firebase project found in the assets. */
async function probeFirebase(scan: UrlScan): Promise<void> {
  const { args, cov, firebaseCfg } = scan;
  if (!firebaseCfg) {
    cov.notApplicable(
      AREA.firebaseRules,
      'no Firebase configuration was found in the served assets',
      'no se encontró configuración de Firebase en los recursos servidos',
    );
  } else if (args.passive) {
    cov.notEvaluated(
      AREA.firebaseRules,
      '--passive: a Firebase backend was detected and its database and storage rules were never tested',
      '--passive: se detectó un backend de Firebase y nunca se comprobaron sus reglas de base de datos y almacenamiento',
    );
  } else if (!(await scan.confirmProbe('Firebase', firebaseTarget(firebaseCfg)))) {
    cov.notEvaluated(
      AREA.firebaseRules,
      'backend probes declined at the prompt — Firebase was detected but never tested',
      'sondas al backend rechazadas en el prompt — se detectó Firebase pero no se probó',
    );
  } else {
    log(`${C.gray}▸ Probing Firebase RTDB & Storage…${C.reset}`);
    scan.findings.push(...(await checkFirebase(firebaseCfg)));
    cov.checked(
      AREA.firebaseRules,
      'Firebase Realtime Database and Storage bucket exposure',
      'Exposición de Firebase Realtime Database y del bucket de Storage',
    );
  }
}

/**
 * The site takes uploads, and from the outside there is no way to tell whether the server
 * reads their content or trusts the name — short of uploading a disguised file, which is an
 * attack, not a scan. Said here so a clean report is not read as "uploads are safe".
 */
function noteUploads(scan: UrlScan): void {
  if (!scan.fileInputSeen) return;
  scan.cov.notEvaluated(
    AREA.uploadValidation,
    'the site has a file upload input, but whether the server checks the content (magic bytes) or only the extension and declared type cannot be seen from outside. Scan the code with `vibeward scan <folder>` to cover it',
    'el sitio tiene un campo de subida de archivos, pero si el servidor comprueba el contenido (magic bytes) o solo la extensión y el tipo declarado no se puede ver desde fuera. Escanea el código con `vibeward scan <carpeta>` para cubrirlo',
  );
}

/** Folds the mixed content in, merges repeated secrets, and hands everything to the report. */
function report(
  scan: UrlScan,
  results: {
    rls: RlsResult | null;
    trustCenter: TrustCenter | null;
    website: WebsiteResult;
    loaded: ConfigLoad | null;
  },
): number {
  const { target, args, cov } = scan;
  const { rls, trustCenter, website, loaded } = results;

  // One key inlined into several bundles is one exposure, not one per file.
  const findings = mergeRepeatedSecrets([...scan.findings, ...scan.mixed.values()]);
  cov.checked(
    AREA.mixedContent,
    args.noWeb
      ? 'Scripts, styles, frames and forms loaded or submitted over plain HTTP — on the home page only (--no-web)'
      : 'Scripts, styles, frames and forms loaded or submitted over plain HTTP, on every crawled page',
    args.noWeb
      ? 'Scripts, estilos, frames y formularios cargados o enviados por HTTP plano — solo en la portada (--no-web)'
      : 'Scripts, estilos, frames y formularios cargados o enviados por HTTP plano, en cada página rastreada',
  );

  const scanned = cov.entries();
  const pending = buildPending({
    scanned,
    rpcs: rls?.rpcs ?? [],
    // From the address itself: the website pass that builds `fingerprint` may not have run.
    // A Trust center is Lovable's alone, so it also names the builder on a custom domain.
    builder:
      builderFromHost(URL.canParse(target) ? new URL(target).hostname : '') ??
      (trustCenter ? 'lovable' : null),
  });

  return finish(
    target,
    findings,
    rls,
    scanned,
    { ...args, active: !args.passive },
    {
      pending,
      trustCenter: trustCenter
        ? { ...trustCenter, lines: contrastTrustCenter(trustCenter, findings, rls) }
        : null,
      fingerprint: website.fingerprint,
      consoleChecked: website.consoleChecked,
      suppressed: website.suppressed,
      notApplicable: loaded ? notApplicableChecks(loaded.config) : undefined,
      notEvaluated: website.notEvaluated,
      configPath: loaded?.path ?? null,
    },
  );
}
