import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, extname, basename, sep } from 'node:path';
import {
  asBrowserBound,
  asLocalOnly,
  BROWSER_ENV_PREFIX,
  sourceLine,
  mergeRepeatedSecrets,
  scanSource,
} from '../checks/secrets.js';
import { scanBackendFile } from '../checks/backend.js';
import { ENV_TEMPLATE, isEnvFile, realEnvValues } from '../checks/env-file.js';
import { checkUploadValidation } from '../checks/uploads.js';
import { analyzeMigrations } from '../checks/migrations.js';
import { finish } from '../reporters/output.js';
import { loadSupabaseExport } from './supabase-export.js';
import { C, log } from '../core/terminal.js';
import { AREA, ledger } from '../core/coverage.js';
import type { CoverageLedger } from '../core/coverage.js';
import { coverage } from '../core/i18n.js';
import { VERSION, isOlder } from '../core/version.js';
import { HISTORY_MAX_COMMITS, onlyDeleted, scanHistory } from './history.js';
import { buildPending } from '../reporters/pending.js';
import {
  builderFromFile,
  collectSignals,
  emptySignals,
  type ReviewSignals,
} from '../checks/review-signals.js';
import type { CoverageEntry } from '../core/coverage.js';
import type { Args } from '../core/args.js';
import type { Finding } from '../core/types.js';

/** Migrations a builder set aside and never applied. */
const DISCARDED_MIGRATION = /(?:^|[\\/])\.bolt[\\/]supabase_discarded_migrations[\\/]/;

const IGNORE_DIRS = new Set([
  // vibeward's own reports: rescanning one would count masked evidence as new findings.
  '.vibeward',
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'out',
  'coverage',
  '.vercel',
  '.turbo',
  '.cache',
  'vendor',
  '.svelte-kit',
]);
const SCAN_EXT = new Set([
  '.js',
  '.ts',
  '.jsx',
  '.tsx',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
  '.astro',
  '.html',
  '.json',
  '.py',
  '.rb',
  '.go',
  '.php',
  '.java',
  '.yaml',
  '.yml',
  '.toml',
  '.sh',
  // GoogleService-Info.plist carries the iOS app's Firebase key; it was the one key in a real
  // repository that no scan ever read.
  '.plist',
  // Mobile code. Flutter's generated firebase_options.dart carries the keys for every
  // platform, and in a real app the web one existed nowhere else — so it was never seen.
  '.dart',
  '.kt',
  '.kts',
  '.swift',
  '.gradle',
]);
const SCAN_FILE = new Set(['Dockerfile', 'dockerfile', 'Procfile']);
const MAX_FILE = 2_000_000; // skip files larger than 2 MB

export interface FolderScan {
  findings: Finding[];
  filesScanned: number;
  migrations: { path: string; content: string }[];
  /** Whether the project looks like a Supabase (direct-to-DB) app vs a server+ORM app. */
  supabaseContext: boolean;
  /** What the pending review items are about: HTML sinks, server entry points, the builder. */
  signals: ReviewSignals;
}

/**
 * What git knows about the folder, when it is a repository.
 *
 * A folder scan used to read everything on disk, so it reported what git never sees: the
 * Firebase sample projects inside Flutter's downloaded plugins, build output, a vendored SDK.
 * Keys in there are somebody else's, and a report that leads with them is not about this repo.
 * Inside a repository the scan now reads what git would — tracked files and untracked ones it
 * does not ignore — plus ignored `.env` files, which are judged as local rather than leaked.
 */
export interface GitView {
  /** Ignored, untracked paths relative to the root, `/`-separated; folders end with `/`. */
  ignored: Set<string>;
  /** Whether any commit, on any branch, ever touched `rel`. */
  everCommitted(rel: string): boolean;
}

export function gitView(root: string): GitView | null {
  const git = (...args: string[]) =>
    spawnSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: 64 * 1024 * 1024,
    });
  const inside = git('rev-parse', '--is-inside-work-tree');
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') return null;
  const listed = git(
    'ls-files',
    '--others',
    '--ignored',
    '--exclude-standard',
    '--directory',
    '-z',
  );
  if (listed.status !== 0) return null;
  return {
    ignored: new Set(listed.stdout.split('\0').filter(Boolean)),
    everCommitted(rel: string): boolean {
      const log = git('log', '--all', '--format=%h', '-1', '--', rel);
      return log.status === 0 && log.stdout.trim() !== '';
    },
  };
}

/** Test code, in the conventions of the languages scanned. */
const TEST_PATH =
  /(^|\/)(?:test|tests|__tests__|spec|specs|fixtures?|e2e|__mocks__|mocks?)\/|\.(?:test|spec)\.[a-z]+$|_test\.(?:dart|go|py)$|Tests?\.(?:kt|swift|java)$/;

/** A real `.env`, as opposed to the committed sample of one. */
function isEnvName(base: string): boolean {
  return isEnvFile(base) && !ENV_TEMPLATE.test(base);
}

interface Collected {
  full: string;
  /** Git ignores it; only ever true for `.env` files, the one ignored kind still read. */
  ignored: boolean;
}

function collectFiles(dir: string, root: string, view: GitView | null): Collected[] {
  const out: Collected[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = join(dir, name);
    let st;
    try {
      // lstat, not stat: a symlink is not followed. Flutter's `.symlinks` point into the
      // package cache, and a link can just as easily point at the home folder or at itself.
      st = lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    const rel = relative(root, full).split(sep).join('/');
    if (st.isDirectory()) {
      if (IGNORE_DIRS.has(name) || view?.ignored.has(`${rel}/`)) continue;
      out.push(...collectFiles(full, root, view));
    } else if (st.size <= MAX_FILE) {
      const ignored = view?.ignored.has(rel) ?? false;
      if (ignored && !isEnvName(name)) continue;
      out.push({ full, ignored });
    }
  }
  return out;
}

/** A report an older vibeward wrote beside the code, before reports went to `.vibeward/`. */
const OLD_REPORT_NAME = /^(?:vibeward-report|vibeward-code-report|informe)-?.*\.md$/i;
const REPORT_FOOTER = /_(?:Generated with|Generado con) vibeward v\d/;

/** Where editors keep their hook settings — the only files whose pinned version runs. */
const HOOK_FILE =
  /(^|\/)\.(?:claude|codex|cursor|windsurf|opencode|gemini|codeium)\/|(^|\/)\.github\/hooks\//;

/** A hook that pins the guard to a version: `npx vibeward@0.8.0 guard`, or a local copy. */
const PINNED_GUARD =
  /vibeward@(\d+\.\d+\.\d+)\s+guard|\.vibeward[\\/](\d+\.\d+\.\d+)[\\/]vibeward\.mjs/g;

function leftoverReport(rel: string): Finding {
  return {
    id: `vibeward_report_in_tree_${rel.replace(/[^A-Za-z0-9]/g, '_')}`,
    label: `A vibeward report sits in the project where git can commit it: ${rel}`,
    severity: 'low',
    check: 3,
    cwe: 'CWE-538',
    source: rel,
    evidence: 'A report from an earlier vibeward, outside .vibeward/ and not ignored by git',
    exploit:
      'A report names where the app is exposed — the file and line of each key, with its first and last characters. Committed to a public repository, it is a map.',
    why: 'Delete it, or move it into .vibeward/reports/, which git ignores. Current versions write there.',
    references: ['https://cwe.mitre.org/data/definitions/538.html'],
    es: {
      label: `Hay un informe de vibeward en el proyecto, donde git puede commitearlo: ${rel}`,
      evidence: 'Un informe de una versión anterior de vibeward, fuera de .vibeward/ y sin ignorar',
      exploit:
        'Un informe dice dónde está expuesta la app: archivo y línea de cada clave, con sus primeros y últimos caracteres. Subido a un repositorio público, es un mapa.',
      why: 'Bórralo, o muévelo a .vibeward/reports/, que git ignora. Las versiones actuales escriben ahí.',
    },
  };
}

/** One finding for every hook file still on an older guard: one problem, one re-run fixes it. */
function outdatedGuard(files: { rel: string; version: string }[]): Finding {
  const version = files[0]!.version;
  const rel = files[0]!.rel;
  const others = files.slice(1).map((f) => f.rel);
  const also = others.length > 0 ? ` — also ${others.join(', ')}` : '';
  const alsoEs = others.length > 0 ? ` — también ${others.join(', ')}` : '';
  return {
    id: 'vibeward_guard_outdated',
    label: `Editor hooks run an older vibeward guard (${version}) in ${files.length} file(s)`,
    severity: 'low',
    check: 3,
    cwe: 'CWE-1104',
    source: rel,
    evidence: `Pinned to vibeward ${version}; this is ${VERSION}${also}`,
    exploit:
      'The guard on every prompt and every edit is running rules this version has since corrected — false alarms included.',
    why: 'Re-run `npx vibeward@latest init` to raise the pin; it rewrites the hook in place and keeps your flags.',
    references: ['https://cwe.mitre.org/data/definitions/1104.html'],
    es: {
      label: `Los hooks del editor corren un guardián de vibeward antiguo (${version}) en ${files.length} archivo(s)`,
      evidence: `Fijado a vibeward ${version}; esta es la ${VERSION}${alsoEs}`,
      exploit:
        'El guardián de cada prompt y cada edición corre reglas que esta versión ya corrigió, falsas alarmas incluidas.',
      why: 'Vuelve a ejecutar `npx vibeward@latest init` para subir la versión; reescribe el hook en su sitio y conserva tus opciones.',
    },
  };
}

/** Files that set security headers outside the framework: a proxy or a host config. */
const HEADER_CONFIG = /\.conf$|^_headers$|^Caddyfile$|^\.htaccess$|^vercel\.json$|^netlify\.toml$/i;
const SECURITY_HEADER =
  /content-security-policy|strict-transport-security|x-frame-options|x-content-type-options/i;

function read(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** `rel` with `/` separators, whatever the platform: how git and the hook patterns spell it. */
function posix(rel: string): string {
  return rel.split(sep).join('/');
}

/** What the walk gathers while it reads the tree, file by file. */
type FolderState = FolderScan & {
  /** A proxy or host config sets security headers, so next.config need not. */
  headersElsewhere: boolean;
  /** Hook files whose pinned guard is older than this version. */
  outdated: { rel: string; version: string }[];
};

export function scanFolder(root: string, view: GitView | null = gitView(root)): FolderScan {
  const state: FolderState = {
    findings: [],
    filesScanned: 0,
    migrations: [],
    supabaseContext: false,
    signals: emptySignals(),
    headersElsewhere: false,
    outdated: [],
  };
  for (const { full, ignored } of collectFiles(root, root, view)) {
    scanFile(state, relative(root, full), full, ignored, view);
  }

  // Headers set by nginx, a host or a proxy are headers the app has; asking for them again in
  // next.config would send someone to fix what is already fixed.
  const { findings, outdated, headersElsewhere } = state;
  if (outdated.length > 0) findings.push(outdatedGuard(outdated));
  const kept = headersElsewhere
    ? findings.filter((f) => f.id !== 'nextjs_no_security_headers')
    : findings;
  return {
    findings: mergeRepeatedSecrets(kept),
    filesScanned: state.filesScanned,
    migrations: state.migrations,
    supabaseContext: state.supabaseContext,
    signals: state.signals,
  };
}

/** Everything the folder scan reads in one file, added to `state`. */
function scanFile(
  state: FolderState,
  rel: string,
  file: string,
  ignored: boolean,
  view: GitView | null,
): void {
  const base = basename(file);
  const ext = extname(file);

  if (rel.includes(`supabase${sep}`)) state.supabaseContext = true;
  // Before the extension filter: `.replit` and `.bolt/` hold files no scanner reads.
  state.signals.builder ??= builderFromFile(rel, base === 'package.json' ? read(file) : null);

  if (ext === '.sql') {
    const content = read(file);
    // Bolt moves a migration the user rejected to `.bolt/supabase_discarded_migrations/`. It
    // never runs against the database, so what it would have done is not what the database is.
    if (content && !DISCARDED_MIGRATION.test(rel)) state.migrations.push({ path: rel, content });
    return;
  }

  const isEnv = isEnvName(base);
  // A sample is read like any other file: a real key in `.env.example` is still a real key.
  const isEnvSample = isEnvFile(base) && ENV_TEMPLATE.test(base);
  if (OLD_REPORT_NAME.test(base) && !ignored) {
    const content = read(file);
    if (content && REPORT_FOOTER.test(content)) state.findings.push(leftoverReport(rel));
  }
  if (HEADER_CONFIG.test(base)) {
    const content = read(file);
    if (content && SECURITY_HEADER.test(content)) state.headersElsewhere = true;
  }
  if (!SCAN_EXT.has(ext) && !SCAN_FILE.has(base) && !isEnv && !isEnvSample) return;

  const content = read(file);
  if (content === null) return;
  state.filesScanned++;

  if (
    (base === 'package.json' && content.includes('@supabase')) ||
    content.includes('.supabase.co')
  ) {
    state.supabaseContext = true;
  }

  // An ignored `.env` that no commit ever touched is on this machine, not in the repo.
  const localOnly = ignored && isEnv && !view?.everCommitted(posix(rel));
  state.findings.push(...secretsIn(content, rel, localOnly));
  state.findings.push(...scanBackendFile(rel, content));
  const pinned = olderPinnedGuard(rel, content);
  if (pinned) state.outdated.push({ rel: posix(rel), version: pinned });
  collectSignals(state.signals, rel, content);
  const upload = checkUploadValidation(rel, content);
  if (upload) state.findings.push(upload);

  // An ignored file is not "in the codebase" — that is what ignoring it means. What is in a
  // committed one decides how bad that is, not what it is called: people name these files
  // however they like, and the values are the part that leaks.
  if ((isEnv || isEnvSample) && !ignored) {
    const committed = committedEnvFile(rel, content, isEnv, isEnvSample, view !== null);
    if (committed) state.findings.push(committed);
  }
}

/** The secrets in one file, judged by where the file lives. */
function secretsIn(content: string, rel: string, localOnly: boolean): Finding[] {
  // In a test, `token = "…"` is a fixture: the generic rule is noise there. A vendor key in a
  // test is still a real key that leaked, so every other rule keeps reading test files.
  const secrets = scanSource(content, rel).filter(
    (f) => f.id !== 'generic_secret_assign' || !TEST_PATH.test(posix(rel)),
  );
  if (!localOnly) return secrets;
  return secrets.map((f) =>
    // Judged by the line it sits on: a `VITE_` key is not local, it ships.
    BROWSER_ENV_PREFIX.test(sourceLine(content, f.source)) ? asBrowserBound(f) : asLocalOnly(f),
  );
}

/** The guard version a hook file pins, when it is older than this one; otherwise null. */
function olderPinnedGuard(rel: string, content: string): string | null {
  if (!HOOK_FILE.test(posix(rel))) return null;
  for (const m of content.matchAll(PINNED_GUARD)) {
    const pinned = m[1] ?? m[2] ?? '';
    if (pinned && isOlder(pinned, VERSION)) return pinned;
  }
  return null;
}

/**
 * An environment file git would commit: high when its values look real, low when they are
 * placeholders in a file called `.env`, nothing for a sample that only holds placeholders.
 */
function committedEnvFile(
  rel: string,
  content: string,
  isEnv: boolean,
  isEnvSample: boolean,
  inGit: boolean,
): Finding | null {
  const real = realEnvValues(content, { sample: isEnvSample });
  if (real.length > 0) {
    return {
      id: 'committed_env_file',
      label: inGit
        ? `Environment file '${rel}' is not ignored by git, and has values that look real`
        : `Environment file '${rel}' is in the codebase, and has values that look real`,
      severity: 'high',
      check: 3,
      cwe: 'CWE-540',
      source: rel,
      // The names, never the values: a report is not where a secret should be copied to.
      evidence: `Values that look real: ${real.join(', ')}`,
      exploit:
        'Anyone with access to the repository, or to a build that ships this file, reads every value in it.',
      why: 'Rotate those values, move them to the host environment, and git-ignore the file. A sample should hold placeholders only (replace-me, your-key-here).',
      references: ['https://cwe.mitre.org/data/definitions/540.html'],
      es: {
        label: inGit
          ? `El archivo de entorno '${rel}' no está ignorado por git y tiene valores que parecen reales`
          : `El archivo de entorno '${rel}' está en el código y tiene valores que parecen reales`,
        evidence: `Valores que parecen reales: ${real.join(', ')}`,
        exploit:
          'Cualquiera con acceso al repositorio, o a un build que incluya este archivo, lee todos sus valores.',
        why: 'Rota esos valores, pásalos a las variables de entorno del hosting e ignora el archivo en git. Una muestra solo debe tener marcadores (replace-me, your-key-here).',
      },
    };
  }
  if (isEnv) {
    // Placeholders today. But a file called `.env` in git is where the next real value
    // gets typed and committed — so it is said, at the lowest level.
    return {
      id: 'committed_env_file',
      label: inGit
        ? `Environment file '${rel}' is not ignored by git (no real values in it yet)`
        : `Environment file '${rel}' is in the codebase (no real values in it yet)`,
      severity: 'low',
      check: 3,
      cwe: 'CWE-540',
      source: rel,
      evidence: 'Every secret-named variable is empty or a placeholder',
      exploit:
        'Nothing is exposed now. The next real value written into this file will be committed with it.',
      why: 'Git-ignore it, or rename it as a sample (.env.example) so nobody fills it in place.',
      references: ['https://cwe.mitre.org/data/definitions/540.html'],
      es: {
        label: inGit
          ? `El archivo de entorno '${rel}' no está ignorado por git (todavía sin valores reales)`
          : `El archivo de entorno '${rel}' está en el código (todavía sin valores reales)`,
        evidence: 'Todas las variables con nombre de secreto están vacías o son marcadores',
        exploit:
          'Hoy no se expone nada. El próximo valor real que se escriba en este archivo se subirá con él.',
        why: 'Ignóralo en git, o renómbralo como muestra (.env.example) para que nadie lo rellene en su sitio.',
      },
    };
  }
  // A sample with only placeholders is what a sample is for: nothing to report.
  return null;
}

/**
 * What a folder scan looked at, decided from the tree it actually walked.
 *
 * Pure and separate from `runFolderScan` so the decisions can be asserted: which of these
 * rows is a `checked` and which is a `not_evaluated` is the whole difference between a report
 * that means something and one that only looks like it does.
 */
export function folderCoverage(input: {
  filesScanned: number;
  migrations: number;
  supabaseContext: boolean;
  supabaseExport: boolean;
}): CoverageEntry[] {
  const { filesScanned, migrations, supabaseContext, supabaseExport } = input;
  const cov = ledger();
  cov.checked(
    AREA.sourceSecrets,
    `Secrets and committed environment files, across ${filesScanned} project files`,
    `Secretos y archivos de entorno subidos al repositorio, en ${filesScanned} archivos del proyecto`,
  );
  cov.checked(
    AREA.backendAuthz,
    'Next.js security headers, server-action authorization and formula injection in the same files',
    'Cabeceras de seguridad de Next.js, autorización en server actions e inyección de fórmulas en esos mismos archivos',
  );
  cov.checked(
    AREA.uploadValidation,
    'File-upload handlers whose type check reads only the extension, the `accept` attribute or the declared MIME type, never the content',
    'Manejadores de subida de archivos cuya comprobación de tipo solo lee la extensión, el atributo `accept` o el tipo MIME declarado, nunca el contenido',
  );

  sqlCoverage(cov, migrations, supabaseContext);

  if (supabaseExport) {
    cov.checked(
      AREA.supabaseExport,
      'Live Supabase audit export (--supabase)',
      'Export de auditoría de Supabase (--supabase)',
    );
  }

  // A folder scan touches no network and no live data at all, whatever flags were passed. The
  // deployed app is therefore entirely outside what this run can speak to — said here rather
  // than left for the reader to infer from the absence of a database section.
  cov.notEvaluated(
    AREA.supabaseRls,
    'The live database was not checked: a folder scan only reads files. Scan the URL to cover it',
    'No se revisó la base de datos en producción: un escaneo de carpeta solo lee archivos. Escanea la URL para cubrirlo',
  );

  return cov.entries();
}

/** What was said about the SQL: the RLS rules apply only where there is Supabase to apply to. */
function sqlCoverage(cov: CoverageLedger, migrations: number, supabaseContext: boolean): void {
  if (migrations > 0 && supabaseContext) {
    cov.checked(
      AREA.sqlMigrations,
      `Supabase/SQL migrations in ${migrations} file(s) (RLS, permissive policies, SECURITY DEFINER, anon grants, dynamic SQL in functions, policies that trust user_metadata, views that skip RLS)`,
      `Migraciones de Supabase/SQL en ${migrations} archivo(s) (RLS, políticas permisivas, SECURITY DEFINER, permisos a anon, SQL dinámico en funciones, políticas que confían en user_metadata, vistas que se saltan RLS)`,
    );
  } else if (migrations > 0) {
    // No Supabase here, so the RLS rules have nothing to say and naming them would suggest the
    // project was judged on a model it does not use.
    cov.checked(
      AREA.sqlMigrations,
      `SQL in ${migrations} file(s) (SECURITY DEFINER and dynamic SQL in functions, grants)`,
      `SQL en ${migrations} archivo(s) (SECURITY DEFINER y SQL dinámico en funciones, permisos)`,
    );
  } else if (supabaseContext) {
    // The loudest silence this scanner had. A Supabase project whose schema is managed in the
    // dashboard, or whose migrations live in another repository, has no .sql here — so every
    // RLS rule finds nothing and the report comes back clean on the exact surface that
    // CVE-2025-48757 is about. Nothing was checked; that has to be what it says.
    cov.notEvaluated(
      AREA.sqlMigrations,
      'this looks like a Supabase project but no .sql migration files were found — RLS, policies and SECURITY DEFINER were never examined. Schema managed in the dashboard is invisible here; scan the live URL, or export it with `vibeward supabase-sql`',
      'esto parece un proyecto de Supabase pero no se encontró ningún archivo de migración .sql — RLS, políticas y SECURITY DEFINER no se examinaron. Un esquema gestionado desde el panel es invisible aquí; escanea la URL en vivo, o expórtalo con `vibeward supabase-sql`',
    );
  } else {
    cov.notApplicable(
      AREA.sqlMigrations,
      'no .sql files in the tree and nothing identifying this as a Supabase project',
      'no hay archivos .sql en el árbol ni nada que identifique esto como un proyecto de Supabase',
    );
  }
}

function entry(id: string, status: CoverageEntry['status'], en: string, es: string): CoverageEntry {
  return { id, status, detail: coverage(en, es) };
}

/**
 * Keys that were added and later deleted, across every branch and tag, and how far back the
 * read went. `findings` are what the tree already reported, so a key still in the code is not
 * reported twice.
 */
function readHistory(
  dir: string,
  findings: Finding[],
): { deleted: Finding[]; coverage: CoverageEntry[] } {
  const deleted: Finding[] = [];
  const rows: CoverageEntry[] = [];
  log(`${C.gray}▸ Reading the git history…${C.reset}`);
  const history = scanHistory(dir);
  if (!history) {
    rows.push(
      entry(
        AREA.gitHistory,
        'not_applicable',
        'not a git repository',
        'no es un repositorio de git',
      ),
    );
  } else {
    deleted.push(...onlyDeleted(history.findings, findings));
    log(`${C.gray}▸ ${history.commits} commit(s) read${C.reset}`);
    if (history.shallow) {
      rows.push(
        entry(
          AREA.gitHistory,
          'not_evaluated',
          `a shallow clone: only ${history.commits} commit(s) are on this machine. In GitHub Actions, check out with fetch-depth: 0`,
          `un clon superficial: en esta máquina solo hay ${history.commits} commit(s). En GitHub Actions, haz el checkout con fetch-depth: 0`,
        ),
      );
    } else {
      rows.push(
        entry(
          AREA.gitHistory,
          'checked',
          // Said with its result, so "searched" cannot be read as "found". The count is of
          // commits with changes of their own — a merge adds none — so it can sit below
          // `git rev-list --all --count`.
          `Keys that were added and later deleted, searched in ${history.commits} commit(s) with changes across every branch and tag (merges add none of their own): ${deleted.length === 0 ? 'none' : `${deleted.length} found`}`,
          `Claves que se agregaron y luego se borraron, buscadas en ${history.commits} commit(s) con cambios de todas las ramas y tags (los merges no agregan nada propio): ${deleted.length === 0 ? 'ninguna' : `${deleted.length} encontrada(s)`}`,
        ),
      );
      if (history.capped) {
        rows.push(
          entry(
            AREA.gitHistory,
            'not_evaluated',
            `commits older than the newest ${HISTORY_MAX_COMMITS} were not read`,
            `no se leyeron los commits anteriores a los ${HISTORY_MAX_COMMITS} más recientes`,
          ),
        );
      }
    }
  }
  return { deleted, coverage: rows };
}

/** White-box: scan a local folder (code + Supabase migrations) plus an optional export. Returns the exit code. */
export function runFolderScan(dir: string, args: Args): number {
  log(`${C.gray}▸ Scanning folder ${dir}…${C.reset}`);
  const view = gitView(dir);
  const { findings, filesScanned, migrations, supabaseContext, signals } = scanFolder(dir, view);
  log(
    `${C.gray}▸ ${filesScanned} file(s) scanned, ${migrations.length} SQL file(s) found${C.reset}`,
  );

  if (migrations.length) findings.push(...analyzeMigrations(migrations, { supabaseContext }));
  if (args.supabaseJson) findings.push(...loadSupabaseExport(args.supabaseJson));

  const scanned = folderCoverage({
    filesScanned,
    migrations: migrations.length,
    supabaseContext,
    supabaseExport: Boolean(args.supabaseJson),
  });

  // The history is read only when asked: on a large repository it is the slow part, and it
  // reads every branch rather than the folder in front of the person.
  if (args.history) {
    const history = readHistory(dir, findings);
    findings.push(...history.deleted);
    scanned.push(...history.coverage);
  } else if (view) {
    scanned.push(
      entry(
        AREA.gitHistory,
        'not_evaluated',
        'the git history was not read: a key deleted from the code is still in the commit that added it. Run with --history to cover it',
        'no se leyó el historial de git: una clave borrada del código sigue en el commit que la agregó. Ejecútalo con --history para cubrirlo',
      ),
    );
  }

  const pending = buildPending({
    scanned,
    signals,
    ignoreUnchecked: supabaseContext ? [] : [AREA.supabaseRls],
  });

  return finish(
    dir,
    findings,
    null,
    scanned,
    { ...args, active: false, folder: true },
    { pending },
  );
}
