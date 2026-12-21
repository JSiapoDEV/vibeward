import { writeSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { buildReport } from './markdown.js';
import { toSarif } from './sarif.js';
import type { RlsResult } from '../checks/supabase.js';
import type { StackFingerprint } from '../checks/page.js';
import type { Finding, SuppressedFinding } from '../core/types.js';
import { localize, localizeFingerprint, coverageText } from '../core/i18n.js';
import type { CoverageLine, Lang } from '../core/i18n.js';
import { isComplete } from '../core/coverage.js';
import { groupRepeated } from '../core/group.js';
import { builderPrompt, type PendingItem } from '../core/pending.js';
import { ciSummary } from './ci.js';
import { defaultReportPath, unignoredInRepo, unignoredWarning, writeReportFile } from './files.js';
import type { TrustCenterView } from './markdown.js';
import type { CoverageEntry } from '../core/coverage.js';
import { C, log, todayISO } from '../core/terminal.js';
import { VERSION, stalenessNotice } from '../core/version.js';

/** The output-related flags a scanner passes through to `finish`. */
export interface FinishOptions {
  date?: string;
  out?: string;
  json?: boolean;
  sarif?: string;
  /** Print the JSON payload on stdout instead of writing report files. */
  stdout?: boolean;
  /** Report language. Defaults to English. */
  lang?: Lang;
  /** False in `--passive`: nothing beyond publicly-served assets was requested. */
  active?: boolean;
  /** A folder scan: the report describes a review of files, not a probe from outside. */
  folder?: boolean;
  /** Also write the CI summary (run page, pinned issue) to this path. */
  summary?: string;
  /** The summary will be readable by anyone: count findings, never name or place them. */
  publicSummary?: boolean;
}

/** Website context that only the URL scanner produces. */
export interface FinishExtras {
  fingerprint?: StackFingerprint | null;
  consoleChecked?: boolean;
  suppressed?: SuppressedFinding[];
  notApplicable?: Map<string, CoverageLine>;
  notEvaluated?: Map<string, CoverageLine>;
  configPath?: string | null;
  /** What is left for a person or an agent to judge. */
  pending?: PendingItem[];
  /** Lovable's published checks, with where this scan agrees and where it does not. */
  trustCenter?: TrustCenterView | null;
}

/**
 * Base name of the report file, in the language the report is written in.
 *
 * A file called `informe-` holding an English document was the smallest possible version of
 * the same defect the `--lang` flag exists to fix: the tool guessing at the reader's language
 * in one place and ignoring it in every other.
 */
const REPORT_STEM: Record<Lang, string> = { en: 'vibeward-report', es: 'informe' };

/**
 * Bumped whenever the `--stdout` payload changes shape. Agents can rely on it.
 *
 * 6 — repeated findings are grouped. A rule that fired in many places is one finding with
 * `meta.count` and an `instances` list (each place's own `id`, `label`, `source`, `evidence`);
 * its `id` is the rule's (`policy_dropped`, not `policy_dropped_orders`) and the names that
 * change from place to place read `…` in its label. `source` and `evidence` are the first
 * place's. The SARIF file still has one result per place.
 *
 * 5 — a `pending` list and a `builderPrompt`. The work vibeward hands on — code it found
 * and cannot judge, the builder's own AI scan, areas it did not look at — as fixed tasks with
 * the files they are about. An agent reading the payload works through `pending` itself; a
 * person without one pastes `builderPrompt` into Lovable, Bolt or v0.
 *
 * 4 — a `coverage` block. The markdown report has always distinguished "checked and clean"
 * from "never looked at"; the payload did not, so an agent reading `--stdout` — which is the
 * documented way for an agent to read a scan — could not tell a passive run over a Supabase
 * app from a full one that found nothing. It reported the second. Absence of a finding is
 * only evidence of safety for the areas in `coverage.checked`, and `coverage.complete` is
 * false whenever anything was skipped.
 *
 * 3 — a `lang` key, and the prose of every finding written in that language. An agent that
 * summarises `why` for a user now needs to know which language it is holding, and the `es`
 * overlay is applied and dropped before serialising, so no finding ever carries both.
 *
 * 2 — `fix` and `autofix` removed from every finding. They were the channel that told an
 * agent what to go and change, and vibeward reports rather than repairs; the remediation a
 * person needs is in `why`. Unrelated to the `schemaVersion` in `vibeward.json`, which is
 * the config format and is still 1.
 */
const SCHEMA_VERSION = 6;

/**
 * Writes every byte to stdout before returning, so the process may exit right after.
 *
 * `process.stdout.write()` followed by `process.exit()` silently truncates at the pipe
 * buffer — 64 KB on macOS — because Node makes stdout non-blocking when it is a pipe and
 * exit does not drain it. A scan of a real site produces a far bigger payload than that,
 * and the agent on the other end would get invalid JSON together with a success exit code.
 * Looping on the raw fd is the only way to be sure the whole thing landed.
 */
function writeAllSync(text: string): void {
  const buf = Buffer.from(text, 'utf8');
  let written = 0;
  while (written < buf.length) {
    try {
      written += writeSync(1, buf, written, buf.length - written);
    } catch (err) {
      // The reader has not caught up yet; retry the same chunk.
      if ((err as NodeJS.ErrnoException).code === 'EAGAIN') continue;
      throw err;
    }
  }
}

/**
 * What a report file is named after: the host for a URL, the folder for a folder. `scan .` used
 * to produce `vibeward-report-..md`, because the base name of `.` is `.`.
 */
export function reportName(target: string): string {
  const base = /^https?:\/\//i.test(target) ? basename(target) : basename(resolve(target));
  const clean = base.replace(/[^\w.-]/g, '_').replace(/^\.+/, '');
  return clean || 'scan';
}

/**
 * Builds the report, writes the outputs and prints the summary. Returns the exit code: 2 when
 * the scan found a critical security finding, 0 otherwise.
 */
export function finish(
  target: string,
  findings: Finding[],
  rls: RlsResult | null,
  scanned: CoverageEntry[],
  opts: FinishOptions,
  extras: FinishExtras = {},
): number {
  const dateISO = opts.date ?? todayISO();
  const lang: Lang = opts.lang ?? 'en';
  // Translated once, here, so the markdown, the JSON payload and the SARIF file can never
  // disagree about what a finding says.
  // Grouped after translating, so the wording that is compared is the wording the reader gets.
  const localized = groupRepeated(findings.map((f) => localize(f, lang)));
  const fingerprint = extras.fingerprint ? localizeFingerprint(extras.fingerprint, lang) : null;
  const suppressed = (extras.suppressed ?? []).map((s) => ({
    ...s,
    finding: localize(s.finding, lang),
  }));

  const report = buildReport({
    target,
    dateISO,
    findings: localized,
    rls,
    scanned,
    lang,
    active: opts.active ?? true,
    fingerprint,
    consoleChecked: extras.consoleChecked,
    suppressed,
    notApplicable: extras.notApplicable,
    notEvaluated: extras.notEvaluated,
    configPath: extras.configPath,
    pending: extras.pending,
    trustCenter: extras.trustCenter,
    folder: opts.folder === true,
  });
  const pending = extras.pending ?? [];
  const payload = buildPayload({
    target,
    dateISO,
    lang,
    report,
    fingerprint,
    localized,
    suppressed,
    scanned,
    rls,
    pending,
    extras,
  });

  if (opts.summary) {
    writeReportFile(
      opts.summary,
      ciSummary({
        target,
        dateISO,
        lang,
        verdict: report.verdict,
        findings: localized,
        pending,
        publicRepo: opts.publicSummary === true,
      }),
    );
  }
  const run: FinishedRun = {
    target,
    lang,
    opts,
    report,
    payload,
    localized,
    fingerprint,
    scanned,
    suppressedCount: suppressed.length,
    // Every file this run wrote, checked once at the end against git.
    written: [opts.summary, opts.sarif].filter((p): p is string => Boolean(p)),
  };
  if (opts.stdout) {
    writeForAgent(run);
  } else {
    printSummary(run, writeReportFiles(run));
  }
  return report.counts.critical > 0 ? 2 : 0;
}

type Report = ReturnType<typeof buildReport>;

/** A scan whose report is built, as the writers and the terminal summary need it. */
interface FinishedRun {
  target: string;
  lang: Lang;
  opts: FinishOptions;
  report: Report;
  payload: object;
  localized: Finding[];
  fingerprint: StackFingerprint | null;
  scanned: CoverageEntry[];
  suppressedCount: number;
  written: string[];
}

/** The coverage rows of one status, in the report's language. */
function coverageRows(
  entries: CoverageEntry[],
  status: CoverageEntry['status'],
  lang: Lang,
): { id: string; detail: string }[] {
  return entries
    .filter((e) => e.status === status)
    .map((e) => ({ id: e.id, detail: coverageText(e.detail, lang) }));
}

function coverageGroups(entries: CoverageEntry[], lang: Lang) {
  return {
    checked: coverageRows(entries, 'checked', lang),
    notEvaluated: coverageRows(entries, 'not_evaluated', lang),
    notApplicable: coverageRows(entries, 'not_applicable', lang),
  };
}

/** The `--json` / `--stdout` payload. Its shape is versioned by SCHEMA_VERSION. */
function buildPayload(input: {
  target: string;
  dateISO: string;
  lang: Lang;
  report: Report;
  fingerprint: StackFingerprint | null;
  localized: Finding[];
  suppressed: SuppressedFinding[];
  scanned: CoverageEntry[];
  rls: RlsResult | null;
  pending: PendingItem[];
  extras: FinishExtras;
}) {
  const { target, dateISO, lang, report, fingerprint, localized, suppressed } = input;
  const { scanned, rls, pending, extras } = input;
  const { verdict, counts, webCounts, webCoverage } = report;
  return {
    schemaVersion: SCHEMA_VERSION,
    tool: 'vibeward',
    version: VERSION,
    target,
    /** What the report is titled after: the host, or the folder's own name for `scan .`. */
    name: reportName(target),
    dateISO,
    lang,
    verdict,
    counts,
    webCounts,
    fingerprint,
    findings: localized,
    // An agent reading this must see what was silenced, or it will "verify" a fix that was
    // never applied and report a site as clean because someone edited a config file.
    suppressed: suppressed.map((s) => ({
      id: s.finding.id,
      label: s.finding.label,
      severity: s.finding.severity,
      reason: s.reason,
    })),
    configPath: extras.configPath ?? null,
    /**
     * What this scan looked at, and what it did not.
     *
     * Without it, `findings: []` has two readings — "checked and clean" and "never looked" —
     * and an agent summarising the payload has no way to pick the right one, so it picks the
     * reassuring one. `complete: false` means at least one area in `notEvaluated` was skipped,
     * and no statement about it can be drawn from this report.
     */
    coverage: {
      // Security areas only, mirroring `counts` vs `webCounts`. A crawl that reached one page
      // cannot judge duplicate titles, and on a single-page site that is most of the website
      // list — folding those in would leave `complete` false on nearly every run, and a flag
      // that is always false is a flag nobody reads. It is a statement about the security
      // verdict's coverage, which is the only verdict this payload gates anything on.
      complete: isComplete(scanned),
      ...coverageGroups(scanned, lang),
      /** The website pass, per check, on its own scale — it never moves `complete`. */
      webChecks: coverageGroups(webCoverage, lang),
    },
    rls,
    /** Fixed tasks for whoever reads this next: review, the builder's scan, unchecked areas. */
    pending: pending.map((p) => ({
      id: p.id,
      kind: p.kind,
      task: coverageText(p.task, lang),
      why: coverageText(p.why, lang),
      files: p.files,
    })),
    /** The same, as one message to paste into a builder's chat. Null when nothing is pending. */
    builderPrompt: builderPrompt(localized, pending, lang),
    /** Lovable's published checks and this scan's reading of them. Null when none was served. */
    trustCenter: extras.trustCenter
      ? {
          pageUrl: extras.trustCenter.pageUrl,
          controls: extras.trustCenter.controls,
          checkedAt: extras.trustCenter.checkedAt,
          expiresAt: extras.trustCenter.expiresAt,
          expired: extras.trustCenter.expired,
          contrast: extras.trustCenter.lines.map((l) => coverageText(l, lang)),
        }
      : null,
  };
}

/**
 * Machine mode: stdout carries the payload and nothing else. Report files are only written
 * when explicitly asked for, so an agent's working tree stays clean.
 */
function writeForAgent(run: FinishedRun): void {
  const { payload, report, localized, opts, written } = run;
  writeAllSync(`${JSON.stringify(payload, null, 2)}\n`);
  if (opts.out) {
    writeReportFile(opts.out, report.markdown);
    written.push(opts.out);
  }
  if (opts.sarif) writeReportFile(opts.sarif, toSarif(localized, VERSION));
  // stderr: stdout carries the payload and nothing else.
  const warning = unignoredWarning(unignoredInRepo(written));
  if (warning) process.stderr.write(`${warning}\n`);
}

/** The markdown report, plus JSON and SARIF when asked for. Returns where the report went. */
function writeReportFiles(run: FinishedRun): string {
  const { target, lang, payload, report, localized, opts, written } = run;
  const outPath = opts.out ?? defaultReportPath(`${REPORT_STEM[lang]}-${reportName(target)}.md`);
  writeReportFile(outPath, report.markdown);
  written.push(outPath);
  if (opts.json) {
    const jsonPath = `${outPath.replace(/\.md$/, '')}.json`;
    writeReportFile(jsonPath, JSON.stringify(payload, null, 2));
    written.push(jsonPath);
  }
  if (opts.sarif) writeReportFile(opts.sarif, toSarif(localized, VERSION));
  return outPath;
}

/** The summary a person reads in the terminal: counts, verdict, gaps and where the files are. */
function printSummary(run: FinishedRun, outPath: string): void {
  const { counts, webCounts, verdict } = run.report;
  const { suppressedCount, fingerprint, scanned, opts, written } = run;
  log(`\n${C.bold}── Summary ──${C.reset}`);
  const line = (c: string, label: string, n: number): void => {
    if (n > 0) log(`  ${c}${label}: ${n}${C.reset}`);
  };
  line(C.red, '🔴 Critical', counts.critical);
  line(C.yellow, '🟠 High', counts.high);
  line(C.yellow, '🟡 Medium', counts.medium);
  line(C.gray, '⚪ Low', counts.low);
  if (counts.critical + counts.high + counts.medium + counts.low === 0)
    log(`  ${C.green}No security findings in the automated scope.${C.reset}`);

  const webTotal = webCounts.critical + webCounts.high + webCounts.medium + webCounts.low;
  if (webTotal > 0) {
    log(`  ${C.cyan}🌐 Website quality: ${webTotal}${C.reset} ${C.dim}(does not gate)${C.reset}`);
  }
  if (suppressedCount > 0) {
    log(`  ${C.yellow}⊘ Suppressed by config: ${suppressedCount}${C.reset}`);
  }
  if (fingerprint) {
    const { score, total } = fingerprint;
    log(`  ${C.dim}Vibe-coded fingerprint: ${score}/${total}${C.reset}`);
  }

  // Printed with the counts, not after the report path: a reader who stops at the summary is
  // exactly the reader who would otherwise take a short findings list as a clean bill.
  const gaps = scanned.filter((e) => e.status === 'not_evaluated');
  if (gaps.length > 0) {
    log(
      `  ${C.yellow}◐ Not evaluated: ${gaps.length}${C.reset} ${C.dim}(see the report)${C.reset}`,
    );
  }

  const vColor = counts.critical > 0 ? C.red : counts.high > 0 ? C.yellow : C.green;
  log(`\n  ${vColor}${verdict}${C.reset}`);
  log(`\n${C.green}✓ Report:${C.reset} ${outPath}`);
  if (opts.json) log(`${C.green}✓ JSON:${C.reset}   ${outPath.replace(/\.md$/, '')}.json`);
  if (opts.sarif) log(`${C.green}✓ SARIF:${C.reset}  ${opts.sarif}`);
  const tracked = unignoredWarning(unignoredInRepo(written));
  if (tracked) log(`\n${C.yellow}${tracked}${C.reset}`);

  const stale = stalenessNotice();
  if (stale) log(`\n${C.yellow}⚠${C.reset} ${C.dim}${stale}${C.reset}`);

  log(
    `\n${C.dim}vibeward.ai${C.reset}  ${C.yellow}★${C.reset} ${C.dim}found this useful? star it:${C.reset} ${C.cyan}https://github.com/JSiapoDEV/vibeward${C.reset}\n`,
  );
}
