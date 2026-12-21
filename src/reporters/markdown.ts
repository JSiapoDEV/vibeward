import { pendingMarkdown, type PendingItem } from '../core/pending.js';
import type { TrustCenter } from '../checks/trust.js';
import { SECRET_IDS } from '../checks/secrets.js';
import type { ReportStrings } from './strings.js';
import { isWeb } from '../core/types.js';
import type { Finding, Severity, SuppressedFinding } from '../core/types.js';
import { coverage, coverageText } from '../core/i18n.js';
import type { CoverageLine, Lang } from '../core/i18n.js';
import type { CoverageEntry } from '../core/coverage.js';
import { VERSION } from '../core/version.js';
import { basename, resolve } from 'node:path';
import { REPORT } from './strings.js';
import type { RlsResult } from '../checks/supabase.js';
import type { StackFingerprint } from '../checks/page.js';
import { WEB_CHECKS } from '../core/web-checks.js';

const SEV_ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/** Places of a grouped finding the report names; the JSON and the SARIF carry all of them. */
const MAX_PLACES = 20;

/**
 * What one place of a group is called: the names its label has where the group's label reads
 * `…` — the policy and the table — instead of the whole sentence again.
 */
function namesOf(label: string, groupLabel: string): string {
  const mine = label.split(/(`[^`]*`)/);
  const names = groupLabel
    .split(/(`[^`]*`)/)
    .map((part, i) => (part === '`…`' ? mine[i] : undefined))
    .filter((n): n is string => Boolean(n));
  return names.length > 0 ? ` — ${names.join(' · ')}` : '';
}

export type SeverityCounts = Record<Severity, number>;

export interface ReportInput {
  target: string;
  dateISO: string;
  /** Findings already localized — `finish` translates once, for every output format. */
  findings: Finding[];
  rls: RlsResult | null;
  scanned: CoverageEntry[];
  /** Which language the report prose is written in. */
  lang: Lang;
  /** False in `--passive`, where nothing beyond public assets was requested. */
  active?: boolean;
  fingerprint?: StackFingerprint | null;
  /** Whether a real browser inspected the console (Playwright present). */
  consoleChecked?: boolean;
  /** Website findings silenced by vibeward.json. Listed, never dropped. */
  suppressed?: SuppressedFinding[];
  /** Checks that do not apply to this site, with the reason from the config. */
  notApplicable?: Map<string, CoverageLine>;
  /** Checks this scan had no input to evaluate, with the reason vibeward measured. */
  notEvaluated?: Map<string, CoverageLine>;
  /** Where the config came from, printed so a reader can go and check it. */
  configPath?: string | null;
  /** Fixed tasks for a person or an agent, rendered before the next steps. */
  pending?: PendingItem[];
  /** A scan of a folder rather than of a URL: the scope, coverage and footer say so. */
  folder?: boolean;
  /** Lovable's published checks, set beside this scan's results. */
  trustCenter?: TrustCenterView | null;
}

/** A Trust center as the report shows it: what it lists, and what this scan makes of it. */
export interface TrustCenterView extends TrustCenter {
  lines: CoverageLine[];
}

const TRUST_TEXT = {
  en: {
    title: 'Lovable Trust center',
    intro: (n: number, url: string) =>
      `This app publishes a [trust page](${url}) with ${n} check(s) Lovable verified on the live deployment. Lovable lists only what passed, and its checks are about how the app is served. Beside this scan:`,
    listed: 'Listed as passing',
  },
  es: {
    title: 'Trust center de Lovable',
    intro: (n: number, url: string) =>
      `Esta app publica una [página de confianza](${url}) con ${n} control(es) que Lovable verificó sobre la versión publicada. Lovable solo lista lo que pasó, y sus controles tratan de cómo se sirve la app. Junto a este escaneo:`,
    listed: 'Publicados como cumplidos',
  },
};

/**
 * Next steps built from the criticals actually found. A fixed list told a project with no
 * Supabase to "enable RLS on the exposed tables", and someone following the steps in order
 * goes looking for tables that do not exist before getting to the key that does.
 */
function criticalSteps(findings: Finding[], s: ReportStrings['steps']): string {
  const critical = findings.filter((f) => f.severity === 'critical');
  const steps: string[] = [];
  const secret = critical.filter(
    (f) => SECRET_IDS.has(f.id) || f.id.startsWith('data_') || f.id.startsWith('git_history_'),
  );
  if (secret.length > 0) steps.push(s.rotate);
  if (
    critical.some((f) =>
      /^(rls_|permissive_policy|policy_dropped_|grant_anon_|view_|dynamic_sql_|rpc_)/.test(f.id),
    )
  ) {
    steps.push(s.rls);
  }
  if (critical.some((f) => f.id.startsWith('firebase_'))) steps.push(s.firebase);
  if (secret.some((f) => /^https?:\/\//.test(f.source ?? ''))) steps.push(s.server);
  if (steps.length === 0) steps.push(s.fix);
  steps.push(s.rescan);
  return steps.map((step, i) => `${i + 1}. ${step}`).join('\n');
}

function trustMarkdown(tc: TrustCenterView, lang: Lang): string {
  const t = TRUST_TEXT[lang];
  let md = `## ${t.title}\n\n${t.intro(tc.controls.length, tc.pageUrl)}\n\n`;
  for (const line of tc.lines) md += `- ${coverageText(line, lang)}\n`;
  md += `\n${t.listed}: ${tc.controls.map((c) => `\`${c}\``).join(', ')}\n\n`;
  return md;
}

export interface ReportOutput {
  markdown: string;
  /** Security only — the counts that drive the verdict and the exit code. */
  counts: SeverityCounts;
  /** Website quality only — reported apart, never gating. */
  webCounts: SeverityCounts;
  verdict: string;
  totalCrit: number;
  /**
   * Per-check state of the website pass, computed once and handed to whoever needs it.
   *
   * The report table and the JSON payload used to be free to disagree about whether a check
   * passed, because each worked it out for itself and only the table was ever read by a
   * person. Returning it from the one place that derives it makes them the same answer by
   * construction rather than by review.
   */
  webCoverage: CoverageEntry[];
}

function tally(findings: Finding[]): SeverityCounts {
  const counts: SeverityCounts = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of findings) counts[f.severity] += 1;
  return counts;
}

/** Checks that need a real browser, so they cannot be claimed as passing without one. */
const NEEDS_BROWSER = new Set(['web_console_errors']);

/**
 * Why a website check produced no verdict, or `null` when it genuinely ran.
 *
 * Three states the report must never blur: "we had nothing to measure" is not "ok", "it does
 * not apply here" is not "we checked", and a check that ran and failed still *ran*. A check
 * silenced by config is absent from this map on purpose — it was evaluated, it failed, and
 * hiding it is what the `suppressed` list exists to disclose. Folding it in here would let a
 * config file convert a failure into "not evaluated", which is the one edit that would make
 * the coverage record lie.
 */
function webCheckSkip(
  id: string,
  consoleChecked: boolean | undefined,
  notApplicable: Map<string, CoverageLine>,
  notEvaluated: Map<string, CoverageLine>,
): { status: CoverageEntry['status']; detail: CoverageLine } | null {
  if (consoleChecked === false && NEEDS_BROWSER.has(id)) {
    return { status: 'not_evaluated', detail: coverage(REPORT.en.noBrowser, REPORT.es.noBrowser) };
  }
  const blind = notEvaluated.get(id);
  if (blind) return { status: 'not_evaluated', detail: blind };
  const declared = notApplicable.get(id);
  if (declared) return { status: 'not_applicable', detail: declared };
  return null;
}

/**
 * One coverage row per website check, from the same derivation the report table renders.
 *
 * Exported so `finish` can put it in the JSON payload without re-deriving it. The website
 * checks are the one family where the ledger is per check rather than per area, because they
 * are the one family that skips per check: a crawl that reached a single page cannot judge
 * duplicate titles, and a page with no images cannot be missing alt text.
 */
export function webCheckCoverage(
  consoleChecked: boolean | undefined,
  notApplicable: Map<string, CoverageLine>,
  notEvaluated: Map<string, CoverageLine>,
): CoverageEntry[] {
  return WEB_CHECKS.map((c) => {
    const skipped = webCheckSkip(c.id, consoleChecked, notApplicable, notEvaluated);
    return skipped
      ? { id: c.id, status: skipped.status, detail: skipped.detail }
      : { id: c.id, status: 'checked' as const, detail: coverage(c.label, c.es) };
  });
}

/**
 * The config's file name, never its path. The report is handed to a client: the auditor's
 * directory layout is not part of the deliverable.
 */
function configName(path: string | null | undefined): string {
  return path ? (path.split(/[\\/]/).pop() ?? 'vibeward.json') : 'vibeward.json';
}

/** The input with its defaults applied, and what more than one section derives from it. */
type ReportContext = ReportInput & {
  t: ReportStrings;
  active: boolean;
  suppressed: SuppressedFinding[];
  notApplicable: Map<string, CoverageLine>;
  notEvaluated: Map<string, CoverageLine>;
  pending: PendingItem[];
  trustCenter: TrustCenterView | null;
  folder: boolean;
  /** Security findings, most severe first. */
  sorted: Finding[];
  web: Finding[];
  counts: SeverityCounts;
  verdict: string;
  /** Whether the report has a website section at all. */
  hasWeb: boolean;
};

function bySeverity(a: Finding, b: Finding): number {
  return SEV_ORDER[a.severity] - SEV_ORDER[b.severity];
}

function verdictOf(counts: SeverityCounts, t: ReportStrings): string {
  if (counts.critical > 0) return t.verdict.critical;
  if (counts.high > 0) return t.verdict.high;
  if (counts.medium > 0) return t.verdict.medium;
  return t.verdict.clean;
}

export function buildReport(input: ReportInput): ReportOutput {
  const t = REPORT[input.lang];
  const security = input.findings.filter((f) => !isWeb(f));
  const web = input.findings.filter(isWeb);
  const counts = tally(security);
  const suppressed = input.suppressed ?? [];
  const r: ReportContext = {
    ...input,
    t,
    active: input.active ?? true,
    suppressed,
    notApplicable: input.notApplicable ?? new Map(),
    notEvaluated: input.notEvaluated ?? new Map(),
    pending: input.pending ?? [],
    trustCenter: input.trustCenter ?? null,
    folder: input.folder ?? false,
    sorted: [...security].sort(bySeverity),
    web,
    counts,
    verdict: verdictOf(counts, t),
    hasWeb: web.length > 0 || suppressed.length > 0 || Boolean(input.fingerprint),
  };

  const markdown = [
    headerSection(r),
    summarySection(r),
    r.rls ? databaseSection(r.rls, t) : '',
    findingsSection(r),
    r.hasWeb ? `---\n\n${webSection(r)}` : '',
    r.trustCenter ? `---\n\n${trustMarkdown(r.trustCenter, r.lang)}` : '',
    coverageSection(r),
    pendingSection(r),
    closingSection(r),
  ].join('');

  return {
    markdown,
    counts,
    webCounts: tally(web),
    verdict: r.verdict,
    totalCrit: counts.critical + counts.high,
    webCoverage: r.hasWeb
      ? webCheckCoverage(r.consoleChecked, r.notApplicable, r.notEvaluated)
      : [],
  };
}

/** Title, what was scanned, when, and how far the scan went. */
function headerSection(r: ReportContext): string {
  const { t, target, dateISO, lang, hasWeb, active, folder } = r;
  let md = '';
  md += `# ${t.title(hasWeb)}\n\n`;
  // A folder is named by its folder name: `scan .` used to print "Application: .".
  md += `**${t.application}:** ${folder ? basename(resolve(target)) : target}\n\n`;
  md += `**${t.date}:** ${dateISO}\n\n`;
  md += `**${lang === 'es' ? 'Alcance' : 'Scope'}:** ${t.scope(hasWeb, active, folder)}\n\n`;
  md += `---\n\n`;
  return md;
}

/** The verdict and the counts by severity. */
function summarySection(r: ReportContext): string {
  const { t, counts, verdict, hasWeb, web, suppressed, configPath } = r;
  let md = '';
  md += `## ${t.executiveSummary}\n\n`;
  md += `> **${verdict}**\n\n`;
  md += `${t.severityTableHead}\n`;
  md += `| ${t.sev.critical} | ${counts.critical} |\n`;
  md += `| ${t.sev.high} | ${counts.high} |\n`;
  md += `| ${t.sev.medium} | ${counts.medium} |\n`;
  md += `| ${t.sev.low} | ${counts.low} |\n\n`;

  if (counts.critical > 0) md += `${t.criticalCallout(counts.critical)}\n\n`;
  if (hasWeb) md += `${t.webAside(web.length)}\n\n`;

  // Right next to the verdict, never buried: a reader has to know the scope was narrowed
  // before they read what the scan concluded.
  if (suppressed.length > 0) {
    md += `${t.suppressionBanner(suppressed.length, configName(configPath))}\n\n`;
  }
  return md;
}

/** The tables the live probe could read, and what that means for the data in them. */
function databaseSection(rls: RlsResult, t: ReportStrings): string {
  let md = `## ${t.dbTitle}\n\n`;
  const how = rls.enumerated > 0 ? t.dbHowEnumerated(rls.enumerated) : t.dbHowCommon(rls.probed);
  if (rls.exposedCount > 0) {
    md += `${t.dbExposedIntro(how, rls.exposedCount)}\n\n`;
    md += `${t.dbTableHead}\n`;
    for (const table of rls.exposed) {
      const pii = table.leakedColumns?.length ? `⚠️ ${table.leakedColumns.join(', ')}` : '—';
      const w =
        table.write === 'writable' ? t.dbWriteYes : table.write === 'blocked' ? t.dbWriteNo : '—';
      md += `| \`${table.table}\` | ${table.rowsTotal ?? '?'} | ${pii} | ${w} |\n`;
    }
    md += `\n`;
    if (rls.piiTables.length) md += `${t.dbPiiNote(rls.piiTables.length)}\n\n`;
    if (rls.writable.length) md += `${t.dbWritableNote(rls.writable.length)}\n\n`;
    // Addressed to the owner, not to an agent. This is an exposure that has already
    // happened, so closing the hole is only half of it — whatever was reachable was
    // reachable to everyone, for as long as it has been live.
    md += `${t.dbHowToClose}\n\n`;
  } else if (rls.probed) {
    md += `${t.dbNoneExposed(how)}\n\n`;
  }
  md += `---\n\n`;
  return md;
}

/** Every security finding, most severe first. */
function findingsSection(r: ReportContext): string {
  const { t, sorted, folder } = r;
  let md = `## ${t.detailedFindings}\n\n`;
  if (sorted.length === 0) return md + `${t.noFindings(folder)}\n\n`;
  sorted.forEach((f, i) => {
    md += securityFinding(f, i + 1, t);
  });
  return md;
}

function securityFinding(f: Finding, n: number, t: ReportStrings): string {
  let md = `### ${n}. ${t.sevHeading[f.severity]} — ${f.label}\n\n`;
  if (f.cwe) md += `**${t.fClassification}:** ${f.cwe}\n\n`;
  if (f.instances) {
    md += `**${t.fPlaces(f.instances.length)}:**\n\n`;
    for (const p of f.instances.slice(0, MAX_PLACES)) {
      const what = namesOf(p.label, f.label);
      const proof = p.evidence ? ` — ${p.evidence}` : '';
      md += `- ${p.source ?? '—'}${what}${proof}\n`;
    }
    if (f.instances.length > MAX_PLACES) {
      md += `\n${t.fMorePlaces(f.instances.length - MAX_PLACES)}\n`;
    }
    md += '\n';
  } else {
    if (f.source) md += `**${t.fWhere}:** ${f.source}\n\n`;
    if (f.evidence) md += `**${t.fEvidence}:** ${f.evidence}\n\n`;
  }
  if (f.exploit) md += `**${t.fExploit}:** ${f.exploit}\n\n`;
  if (f.impact) md += `**${t.fImpact}:** ${f.impact}\n\n`;
  md += `**${t.fWhy}:** ${f.why}\n\n`;
  if (f.references?.length) {
    md += `**${t.fReferences}:** ${f.references.map((r) => `<${r}>`).join(' · ')}\n\n`;
  }
  // The checklist number stays in the JSON and the SARIF, where a tool can use it. In the
  // report it pointed at a list the reader does not have.
  return md;
}

/** The website section: its own scale, its own table, and no effect on the verdict. */
function webSection(r: ReportContext): string {
  const { t, fingerprint } = r;
  let md = `## ${t.webTitle}\n\n`;
  md += `${t.webBlurb}\n\n`;

  if (fingerprint) {
    md += t.fingerprint(fingerprint.score, fingerprint.total);
    if (fingerprint.signals.length) md += ` — ${fingerprint.signals.join(' · ')}`;
    md += `\n\n`;
    const stack = [fingerprint.framework, fingerprint.platformDomain]
      .filter(Boolean)
      .join(t.stackOn);
    if (stack) md += `**${t.stackDetected}:** ${stack}\n\n`;
  }

  return md + webChecklist(r) + suppressedTable(r) + webFindings(r);
}

/** One row per website check: passed, failed, silenced, or not judged and why. */
function webChecklist(r: ReportContext): string {
  const { t, lang, web, suppressed, configPath } = r;
  const found = new Map(web.map((f) => [f.id, f]));
  const silenced = new Map(suppressed.map((s) => [s.finding.id, s]));

  // "You told us to ignore it" is a fourth state, handled below against `silenced` — it is
  // not a coverage state, because a suppressed check ran and failed.
  const skip = (id: string): { status: string; reason: string } | null => {
    const s = webCheckSkip(id, r.consoleChecked, r.notApplicable, r.notEvaluated);
    if (!s) return null;
    const status = s.status === 'not_evaluated' ? t.statusNotEvaluated : t.statusNotApplicable;
    return { status, reason: coverageText(s.detail, lang) };
  };

  const passed = WEB_CHECKS.filter(
    (c) => !found.has(c.id) && !silenced.has(c.id) && skip(c.id) === null,
  );
  const labelOf = (c: (typeof WEB_CHECKS)[number]): string => (lang === 'es' ? c.es : c.label);

  const checkable = WEB_CHECKS.filter((c) => skip(c.id) === null && !silenced.has(c.id));
  let md = t.checksPassed(passed.length, checkable.length);
  if (suppressed.length > 0) md += t.suppressedInline(suppressed.length, configName(configPath));
  md += `\n\n`;
  // No "Fixable by" column: it existed to tell an agent how far it could go on its own, and
  // vibeward no longer has an opinion on that because it no longer fixes anything.
  md += `${t.webTableHead}\n`;
  for (const c of WEB_CHECKS) {
    const skipped = skip(c.id);
    if (skipped) {
      md += `| ${labelOf(c)} | ${skipped.status} | — | ${skipped.reason} |\n`;
      continue;
    }
    const hidden = silenced.get(c.id);
    if (hidden) {
      md += `| ${labelOf(c)} | ${t.statusSuppressed} | ${t.webSev[hidden.finding.severity]} | ${hidden.reason} |\n`;
      continue;
    }
    const f = found.get(c.id);
    if (!f) {
      md += `| ${labelOf(c)} | ${t.statusOk} | — | — |\n`;
      continue;
    }
    md += `| ${labelOf(c)} | ${t.statusFail} | ${t.webSev[f.severity]} | — |\n`;
  }
  md += `\n`;
  return md;
}

/** What vibeward.json silenced, with the reason it gave. Empty when nothing was. */
function suppressedTable(r: ReportContext): string {
  const { t, suppressed, configPath } = r;
  if (suppressed.length === 0) return '';
  let md = `### ${t.suppressedTitle(suppressed.length)}\n\n`;
  md += `${t.suppressedBlurb(configName(configPath))}\n\n`;
  md += `${t.suppressedTableHead}\n`;
  for (const s of suppressed) {
    md += `| ${s.finding.label} | ${t.webSev[s.finding.severity]} | ${s.reason} |\n`;
  }
  md += `\n`;
  return md;
}

/** Every website finding, most severe first. */
function webFindings(r: ReportContext): string {
  const { t, web } = r;
  if (!web.length) return '';
  const sorted = [...web].sort(bySeverity);
  let md = `### ${t.webFindingsTitle}\n\n`;
  sorted.forEach((f, i) => {
    md += `#### ${i + 1}. ${t.webSev[f.severity]} — ${f.label}\n\n`;
    if (f.evidence) md += `**${t.fEvidence}:** ${f.evidence}\n\n`;
    if (f.impact) md += `**${t.fImpact}:** ${f.impact}\n\n`;
    md += `**${t.fWhy}:** ${f.why}\n\n`;
    if (f.meta?.pages?.length) {
      const shown = f.meta.pages.slice(0, 8);
      md += `**${t.fPages}:** ${shown.map((p) => `\`${p}\``).join(', ')}`;
      md +=
        f.meta.pages.length > shown.length
          ? ` (+${f.meta.pages.length - shown.length})\n\n`
          : `\n\n`;
    }
    if (f.references?.length) {
      md += `**${t.fReferences}:** ${f.references.map((ref) => `<${ref}>`).join(' · ')}\n\n`;
    }
  });
  return md;
}

/** What the scan verified, and — under their own heading — what it did not. */
function coverageSection(r: ReportContext): string {
  const { t, lang, scanned, folder, hasWeb, consoleChecked } = r;
  let md = `---\n\n`;
  md += `## ${t.coverageTitle}\n\n`;
  md += `${t.coverageBlurb(folder)}\n\n`;
  md += `### ${t.verifiedAutomatically}\n`;
  const verified = scanned.filter((e) => e.status === 'checked');
  if (verified.length === 0) md += `${t.nothingVerified}\n`;
  for (const e of verified) md += `- ${coverageText(e.detail, lang)}\n`;

  // The gaps, under their own heading rather than mixed into the list above. They used to be
  // pushed into the same array and printed under "Verified automatically", so a declined
  // backend probe was rendered as something the scan had verified — the precise inversion
  // this section exists to prevent.
  const gaps = scanned.filter((e) => e.status !== 'checked');
  if (gaps.length > 0) {
    md += `\n### ${t.notVerifiedTitle}\n\n`;
    md += `${t.notVerifiedBlurb}\n\n`;
    // One prompt gates two areas, so declining it produces two rows carrying the same
    // sentence. They stay separate in the payload, where the ids are what an agent reads;
    // printing the sentence twice to a person just looks like a bug.
    const seen = new Set<string>();
    for (const e of gaps) {
      const text = coverageText(e.detail, lang);
      if (seen.has(text)) continue;
      seen.add(text);
      const mark = e.status === 'not_evaluated' ? t.statusNotEvaluated : t.statusNotApplicable;
      md += `- ${mark} — ${text}\n`;
    }
  }
  if (hasWeb && consoleChecked === false) md += `\n${t.playwrightNote}\n`;
  return md;
}

/** The tasks left for a person or an agent. Empty when there are none. */
function pendingSection(r: ReportContext): string {
  const section = pendingMarkdown(r.findings, r.pending, r.lang);
  return section ? `\n---\n\n${section}` : '';
}

/** What to do next, and the footer. */
function closingSection(r: ReportContext): string {
  const { t, counts, sorted, folder, hasWeb, web } = r;
  let md = `\n---\n\n## ${t.nextStepsTitle}\n\n`;
  md += `${counts.critical > 0 ? criticalSteps(sorted, t.steps) : t.nextStepsNormal(folder)}\n\n`;
  if (hasWeb && web.length > 0) md += `${t.initHint}\n\n`;

  md += `---\n\n`;
  // No claim about who authorized this. vibeward is not in a position to certify the
  // operator's relationship to the site, and a report that asserts it on their behalf is a
  // liability the moment it is forwarded to anyone.
  md += `${t.footer(VERSION, folder)}\n`;
  return md;
}
