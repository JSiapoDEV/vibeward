export type Severity = 'critical' | 'high' | 'medium' | 'low';

/**
 * Which family a finding belongs to. Absent means `security`, so every existing
 * finding keeps working untouched.
 *
 * `web` findings are quality/visibility problems, not vulnerabilities: they live in
 * their own report section, never enter the severity counts or the SARIF output, and
 * never influence the exit code. Mixing them would dilute the security verdict.
 */
export type FindingKind = 'security' | 'web';

/**
 * The reader-facing prose of a finding in Spanish, overlaid on the English when the report
 * is built with `--lang es`.
 *
 * Every field is optional and falls back to the English one, so a half-translated finding
 * degrades into a mixed-language report rather than an empty section — but the contract test
 * asserts the set is complete, because "it falls back" is how a translation quietly rots.
 * The technical fields (`id`, `cwe`, `source`, `references`, `meta`) are never translated:
 * they are identifiers and URLs, and an agent parsing `--stdout` keys off them.
 */
export type FindingES = Partial<Pick<Finding, 'label' | 'evidence' | 'exploit' | 'impact' | 'why'>>;

export interface Finding {
  id: string;
  label: string;
  severity: Severity;
  /** Family this belongs to. Absent = `security`. */
  kind?: FindingKind;
  /** Item in the 25-point security checklist. Web findings have none. */
  check?: number;
  /** Weakness classification, e.g. "CWE-863". */
  cwe?: string;
  /** Where it lives: a URL, bundle path, or `table.column`. */
  source?: string;
  /** What proves it (counts, snippets, column names). */
  evidence?: string;
  /** How it is abused, concretely, for this instance. */
  exploit?: string;
  /** Quantified consequence (rows, data, money at risk). */
  impact?: string;
  /**
   * Why it matters, in business language, and what a correct version looks like.
   *
   * There is deliberately no `fix` snippet and no `autofix` field. vibeward detects and
   * reports; it does not hand an agent something shaped like a work order. Those two fields
   * were an instruction channel to an agent, and every one of them was an invitation to
   * start editing a site nobody asked it to edit. What a reader needs — what is missing and
   * what a correct one looks like — belongs here, in prose a human can act on.
   */
  why: string;
  /** CVE / CWE / vendor-docs URLs for the client's AI and reviewers. */
  references?: string[];
  /** Structured context (the affected table, the pages involved, a count). */
  meta?: { table?: string; pages?: string[]; count?: number };
  /**
   * Every place a grouped finding was found, when one rule fired more than once. Set only by
   * `groupRepeated`, after the scan: the checks still report one finding per place, and the
   * SARIF output still gives each place its own result.
   */
  instances?: FindingInstance[];
  /** Spanish prose for `--lang es`. Missing fields fall back to the English above. */
  es?: FindingES;
}

/** One place a grouped finding was found: what it was called there, and where. */
export interface FindingInstance {
  id: string;
  label: string;
  source?: string;
  evidence?: string;
}

/** True for quality/visibility findings, which are reported apart from security ones. */
export function isWeb(f: Finding): boolean {
  return f.kind === 'web';
}

/**
 * What the owner says the site is meant to be. vibeward then checks reality against that
 * intention instead of against one fixed idea of a correct site — which is why declaring
 * `aiCrawlers: 'blocked'` does not silence a check, it flips it: an incomplete block
 * becomes the finding, because you believed you were blocking and you are not.
 */
export interface VibewardIntent {
  /** `blocked` = AI crawlers are shut out on purpose. Default `open`. */
  aiCrawlers?: 'open' | 'blocked';
  /** What kind of thing this is. Default `website`. */
  siteType?: 'website' | 'app' | 'internal';
}

/** A silenced check. `reason` is mandatory: an undocumented silence is not a decision. */
export interface Suppression {
  id: string;
  reason: string;
}

/** `vibeward.json` — read from local disk only, never from the site being scanned. */
export interface VibewardConfig {
  schemaVersion?: number;
  intent?: VibewardIntent;
  suppress?: Suppression[];
  /** How often the guard may interrupt. */
  guard?: { level?: GuardLevel };
}

/** A finding that was produced, failed, and was silenced by config — never deleted. */
export interface SuppressedFinding {
  finding: Finding;
  reason: string;
}

/** A public BaaS config recovered from the client bundle so its data API can be probed. */
export interface SupabaseConfig {
  projectUrl: string;
  /** The public key used to probe: an anon JWT or an `sb_publishable_`/`sb_secret_` key. */
  anonKey: string | null;
  /** How the probe key was classified, for reporting. */
  keyKind?: 'anon-jwt' | 'publishable' | 'secret';
}

/**
 * How often the guard may interrupt the person, chosen by them.
 *
 * `warn`   — never interrupts. Every match reaches the model as a note, and the person sees
 *            them all in the summary at the end of the turn. For someone who leaves the agent
 *            running and reviews afterwards.
 * `medium` — the default. Asks before a CRITICAL change the agent chose to make; everything
 *            else is a note plus the summary.
 * `high`   — asks before any flagged change, refuses a critical one, and stops a critical
 *            prompt.
 *
 * No level approves anything on the person's behalf. The softest answer is still a note the
 * model reads; the summary exists so that a note the person never saw is not a note lost.
 */
export type GuardLevel = 'warn' | 'medium' | 'high';

/** Where `init` installs: this project, or the user's own settings for every project. */
export type Scope = 'project' | 'user';
