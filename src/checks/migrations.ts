import type { Finding, Severity } from '../core/types.js';
import {
  bareName,
  blankComments,
  blankLiterals,
  closingParen,
  cutAtKeyword,
  dropCalls,
  isTextType,
  lineAt,
  literalText,
  parseFunctions,
  splitTopLevel,
  statementEnd,
  type SqlFunction,
} from './sql-text.js';

/** What every pgTAP test runs: `select plan(3)` or `select no_plan()`, then `finish()`. */
const PGTAP_CALL =
  /\b(?:select|perform)\s+(?:\*\s+from\s+)?(?:\w+\.)?(?:plan\s*\(\s*\d+\s*\)|no_plan\s*\(\s*\)|finish\s*\(\s*\))/i;

/**
 * A script that opens a transaction and rolls it back, committing nothing: a test written in
 * plain SQL, which leaves the database as it found it. Comments and psql's own commands
 * (`\echo`) around it do not count.
 */
function rolledBack(sql: string): boolean {
  const body = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/^\s*\\.*$/gm, ' ')
    .trim();
  return (
    /^(?:begin|start\s+transaction)\b/i.test(body) &&
    /\brollback\s*;?$/i.test(body) &&
    !/^\s*commit\b/im.test(body)
  );
}

/**
 * SQL that never runs against the project's database, so what it would do is not what the
 * database is:
 * - Bolt moves a migration the user rejected to `.bolt/supabase_discarded_migrations/`.
 * - `supabase/tests/` holds pgTAP tests, run by `supabase test db` against the local database
 *   it starts. A test switches RLS off or runs dynamic SQL to set up the case it checks.
 *
 * The folder alone does not make a test. The guard is handed absolute paths, and a project may
 * sit inside a folder that happens to be called `supabase/tests`; then its own migrations, its
 * schema and the SQL inside its code are all under it. So the file has to be SQL in the last
 * `supabase/tests/` of the path, and read like a test: pgTAP, or plain SQL that rolls back.
 */
export function neverApplied(path: string, content: string): boolean {
  const p = path.replace(/\\/g, '/');
  if (/(?:^|\/)\.bolt\/supabase_discarded_migrations\//.test(p)) return true;
  const last = [...p.matchAll(/(?:^|\/)supabase\//g)].pop();
  return (
    last !== undefined &&
    p.slice(last.index + last[0].length).startsWith('tests/') &&
    /\.sql$/i.test(p) &&
    (PGTAP_CALL.test(content) || rolledBack(content))
  );
}

export interface SqlFile {
  path: string;
  content: string;
}

const LINTER = 'https://supabase.com/docs/guides/database/database-linter?lint=';

// ─── Policies that let everyone through ────────────────────────────────────────────────────
//
// `USING (true)` is not one finding but two. On `FOR SELECT` it is how public content is
// published — Supabase's own examples write "Public profiles are viewable by everyone" exactly
// that way — and it only becomes a leak when the table holds something personal. On UPDATE,
// DELETE or ALL it lets whoever it names rewrite every row, which is never what anyone meant.
// Both get reported; only the second is critical, so a public blog does not fail a build.

/** Roles no request from outside can hold. A policy only for these grants nothing to visitors. */
const INTERNAL_ROLES = new Set([
  'postgres',
  'service_role',
  'supabase_admin',
  'supabase_auth_admin',
  'supabase_storage_admin',
  'supabase_functions_admin',
  'supabase_realtime_admin',
  'supabase_replication_admin',
  'supabase_read_only_user',
  'dashboard_user',
  'authenticator',
  'pgbouncer',
]);

export type PolicyCommand = 'select' | 'insert' | 'update' | 'delete' | 'all';

export interface OpenPolicy {
  table: string;
  policy: string;
  /** Lowercased; `all` when the policy does not say, which is Postgres's default. */
  command: PolicyCommand;
  /** Lowercased role names; `['public']` when the policy does not say. */
  roles: string[];
  source: string;
  evidence: string;
}

const VERB: Record<PolicyCommand, [string, string]> = {
  select: ['read', 'leer'],
  insert: ['add rows to', 'agregar filas a'],
  update: ['change', 'cambiar'],
  delete: ['delete', 'borrar'],
  all: ['read, change and delete', 'leer, cambiar y borrar'],
};

/**
 * The finding for a policy that matches every row, or null when no outside caller holds any of
 * its roles. Shared by the migration reader and the live-database export so both say the same.
 */
export function openPolicyFinding(p: OpenPolicy): Finding | null {
  const reachable = p.roles.filter((r) => !INTERNAL_ROLES.has(r));
  if (reachable.length === 0) return null;
  const anyone = reachable.some((r) => r === 'public' || r === 'anon');
  const signedIn = !anyone && reachable.includes('authenticated');
  const who = anyone
    ? 'anyone'
    : signedIn
      ? 'any signed-in user'
      : `every member of ${reachable.join(', ')}`;
  const quien = anyone
    ? 'cualquiera'
    : signedIn
      ? 'cualquier usuario con sesión'
      : `todo miembro de ${reachable.join(', ')}`;
  const [verb, verbo] = VERB[p.command];
  const readOnly = p.command === 'select';
  return {
    id: 'permissive_policy',
    es: {
      label: `La política \`${p.policy}\` deja a ${quien} ${verbo} todas las filas de \`${p.table}\``,
      exploit: readOnly
        ? `La política casa con todas las filas, así que ${quien} puede leer la tabla entera por la API pública.`
        : `La política casa con todas las filas, así que ${quien} puede ${verbo} cualquier fila por la API pública, incluidas las de otros usuarios.`,
      why: readOnly
        ? 'Está bien si la tabla es contenido público a propósito — un blog, un menú, perfiles públicos. Si guarda algo personal, filtra por el propietario, por ejemplo `auth.uid() = user_id`.'
        : 'Una política que siempre es verdadera es lo mismo que no tener política. Escribe la condición que describe quién puede tocar la fila, por ejemplo `auth.uid() = user_id`.',
    },
    label: `Policy \`${p.policy}\` lets ${who} ${verb} every row of \`${p.table}\``,
    severity: readOnly ? 'medium' : 'critical',
    check: 7,
    cwe: 'CWE-863',
    source: p.source,
    evidence: p.evidence,
    exploit: readOnly
      ? `The policy matches every row, so ${who} can read the whole table through the public API.`
      : `The policy matches every row, so ${who} can ${verb} any row through the public API, other users' included.`,
    why: readOnly
      ? 'Fine if the table is meant to be public content — a blog, a menu, public profiles. If it holds anything personal, filter by the owner, e.g. `auth.uid() = user_id`.'
      : 'A policy that is always true is the same as no policy. Write the condition that describes who may touch the row, such as `auth.uid() = user_id`.',
    references: ['https://supabase.com/docs/guides/database/postgres/row-level-security'],
    meta: { table: p.table },
  };
}

/** `(true)`, `((true))`, `(1=1)` — an expression that admits every row. */
function alwaysTrue(expr: string): boolean {
  return /^(?:true|1=1)$/i.test(expr.replace(/[\s()]/g, ''));
}

const CREATE_POLICY =
  /\bcreate\s+policy\s+("[^"]+"|\w+)\s+on\s+((?:"[^"]+"|\w+)\s*\.\s*)?("[^"]+"|\w+)/gi;

function analyzeOpenPolicies(files: SqlFile[], state?: MigrationState): Finding[] {
  const findings: Finding[] = [];
  for (const { path, content } of files) {
    const text = blankComments(content);
    CREATE_POLICY.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CREATE_POLICY.exec(text)) !== null) {
      // Dropped or replaced by a later migration: what it allowed is no longer allowed.
      if (!livePolicy(state, path, m.index)) continue;
      const end = statementEnd(text, m.index);
      // Everything after `ON table`, so a policy named "anyone to select" is not read as roles.
      const rest = text.slice(m.index + m[0].length, end);
      const head = cutAtKeyword(rest, ['using', 'with']);
      if (/\bas\s+restrictive\b/i.test(head)) continue; // narrows others; grants nothing
      const command = (/\bfor\s+(all|select|insert|update|delete)\b/i
        .exec(head)?.[1]
        ?.toLowerCase() ?? 'all') as PolicyCommand;
      if (command === 'insert') continue; // no USING; an open insert is a form, not a leak
      const usingAt = head.length;
      if (!/^using\s*\(/i.test(rest.slice(usingAt))) continue;
      const open = rest.indexOf('(', usingAt);
      if (!alwaysTrue(rest.slice(open + 1, closingParen(rest, open)))) continue;
      const roles = (/\bto\s+([\s\S]+?)\s*$/i.exec(head)?.[1] ?? 'public')
        .split(',')
        .map((r) => bareName(r.trim()) ?? '')
        .filter(Boolean);
      const finding = openPolicyFinding({
        table: bareName(m[3]) ?? '',
        policy: bareName(m[1]) ?? '',
        command,
        roles,
        source: `${path}:${lineAt(content, m.index)}`,
        evidence: text.slice(m.index, end).replace(/\s+/g, ' ').trim().slice(0, 160),
      });
      if (finding) findings.push(finding);
    }
  }
  return findings;
}

// ─── Dynamic SQL a caller writes ────────────────────────────────────────────────────────────
//
// PostgREST serves every function in the exposed schema at `/rest/v1/rpc/<name>`, so a
// PL/pgSQL function that pastes one of its text arguments into an `EXECUTE` hands whoever holds
// the anon key a SQL console. The three safe ways to get a value into dynamic SQL are passing
// it with `USING`, quoting it with `quote_ident`/`quote_literal`/`quote_nullable`, and
// `format()` with `%I` or `%L`. Everything else that mentions the argument is the injection.

const EXECUTE = /\bexecute\b(?!\s+(?:function|procedure)\b)/gi;
const ASSIGNMENT = /(?<![\w.$])([a-z_]\w*)\s*:=/gi;
const SAFE_QUOTING = ['quote_ident', 'quote_literal', 'quote_nullable'];
const FORMAT_CALL = /\bformat\s*\(/gi;
const FORMAT_SPEC = /%(?:(\d+)\$)?-?\d*([sIL%])/g;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The first of `names` that `sql` uses outside a literal and outside a quoting call. */
function mentions(sql: string, names: string[]): string | null {
  const plain = blankLiterals(dropCalls(sql, SAFE_QUOTING)).toLowerCase();
  for (const n of names) {
    const re = n.startsWith('$')
      ? new RegExp(`${escapeRe(n)}(?!\\d)`)
      : new RegExp(`(?<![\\w.$"])${escapeRe(n)}(?![\\w$])`);
    if (re.test(plain)) return n;
  }
  return null;
}

/**
 * The first of `names` that reaches `expr` unquoted. `format()` is read spec by spec: an
 * argument bound to `%I` or `%L` is quoted by Postgres, one bound to `%s` is pasted in as-is.
 */
function unsafeReference(expr: string, names: string[]): string | null {
  let rest = expr;
  for (;;) {
    FORMAT_CALL.lastIndex = 0;
    const m = FORMAT_CALL.exec(rest);
    if (!m) break;
    const open = m.index + m[0].length - 1;
    const close = closingParen(rest, open);
    const args = splitTopLevel(rest.slice(open + 1, close));
    const fmt = literalText(args[0] ?? '');
    if (fmt === null) {
      // The template itself is not a literal, so its specs cannot be read: any argument that
      // mentions the input counts, and so does the template.
      for (const a of args) {
        const hit = mentions(a, names);
        if (hit) return hit;
      }
    } else {
      let next = 1;
      FORMAT_SPEC.lastIndex = 0;
      let s: RegExpExecArray | null;
      while ((s = FORMAT_SPEC.exec(fmt)) !== null) {
        if (s[2] === '%') continue;
        const pos = s[1] ? Number(s[1]) : next;
        next = pos + 1;
        if (s[2] !== 's') continue;
        const hit = mentions(args[pos] ?? '', names);
        if (hit) return hit;
      }
    }
    rest = `${rest.slice(0, m.index)}''${rest.slice(close + 1)}`;
  }
  return mentions(rest, names);
}

/** Roles each function has had EXECUTE revoked from, keyed by bare function name. */
function revokedRoles(files: SqlFile[]): {
  byFunction: Map<string, Set<string>>;
  bySchema: Map<string, Set<string>>;
} {
  const byFunction = new Map<string, Set<string>>();
  const bySchema = new Map<string, Set<string>>();
  const roles = (list: string) =>
    list
      .replace(/\b(?:cascade|restrict)\b/gi, '')
      .split(',')
      .map((r) => r.trim().toLowerCase())
      .filter(Boolean);
  const add = (map: Map<string, Set<string>>, key: string, list: string) => {
    const set = map.get(key) ?? new Set<string>();
    for (const r of roles(list)) set.add(r);
    map.set(key, set);
  };
  for (const { content } of files) {
    const text = blankComments(content);
    const one =
      /revoke\s+(?:execute|all(?:\s+privileges)?)\s+on\s+function\s+((?:"[^"]+"|\w+)\s*\.\s*)?("[^"]+"|\w+)[^;]*?\s+from\s+([^;]+)/gi;
    let m: RegExpExecArray | null;
    while ((m = one.exec(text)) !== null) add(byFunction, bareName(m[2]) ?? '', m[3]!);
    const all =
      /revoke\s+(?:execute|all(?:\s+privileges)?)\s+on\s+all\s+functions\s+in\s+schema\s+("[^"]+"|\w+)\s+from\s+([^;]+)/gi;
    while ((m = all.exec(text)) !== null) add(bySchema, bareName(m[1]) ?? '', m[2]!);
  }
  return { byFunction, bySchema };
}

function dynamicSqlFinding(
  fn: SqlFunction,
  path: string,
  content: string,
  at: number,
  statement: string,
  revoked: Set<string>,
): Finding {
  const exposedSchema = (fn.schema ?? 'public') === 'public';
  const anon = exposedSchema && !revoked.has('anon');
  const signedIn = exposedSchema && !revoked.has('authenticated');
  const severity: Severity = fn.securityDefiner
    ? anon
      ? 'critical'
      : signedIn
        ? 'high'
        : 'medium'
    : anon || signedIn
      ? 'high'
      : 'medium';
  const who = anon
    ? 'anyone holding the anon key, which ships in the browser bundle,'
    : signedIn
      ? 'any signed-in user'
      : 'whoever can call it';
  const quien = anon
    ? 'cualquiera con la clave anon, que viaja en el bundle del navegador,'
    : signedIn
      ? 'cualquier usuario con sesión'
      : 'quien pueda llamarla';
  const rights = fn.securityDefiner
    ? 'As SECURITY DEFINER it runs with its owner’s rights, so RLS does not apply to what it executes.'
    : 'It runs with the caller’s rights, so RLS still applies — but the caller chooses the statement.';
  const derechos = fn.securityDefiner
    ? 'Como SECURITY DEFINER se ejecuta con los derechos de su propietario, así que RLS no se aplica a lo que ejecuta.'
    : 'Se ejecuta con los derechos de quien la llama, así que RLS sigue aplicando — pero quien llama elige la sentencia.';
  return {
    id: `dynamic_sql_${fn.name}`,
    es: {
      label: `La función \`${fn.name}\` ejecuta SQL armado con lo que envía quien la llama`,
      exploit: `PostgREST publica las funciones del esquema expuesto en \`/rest/v1/rpc/${fn.name}\`, y ${quien} puede llamarla con un texto que termina dentro del SQL que ejecuta. ${derechos}`,
      impact:
        'Una función así es una consola SQL remota para quien la encuentre: leer, cambiar o borrar datos queda a una petición de distancia.',
      why: 'Los valores tienen que llegar al SQL dinámico como parámetros (`EXECUTE … USING`) o entrecomillados: `format()` con `%I` para nombres y `%L` para valores, o `quote_ident()` / `quote_literal()`. Una función que ejecuta el texto que recibe no debería estar en un esquema expuesto; si existe para migraciones, quítale EXECUTE a `anon` y `authenticated`.',
    },
    label: `Function \`${fn.name}\` runs SQL built from what its caller sends`,
    severity,
    check: 10,
    cwe: 'CWE-89',
    source: `${path}:${lineAt(content, at)}`,
    evidence: `EXECUTE ${statement.replace(/\s+/g, ' ').trim()}`.slice(0, 160),
    exploit: `PostgREST serves functions in the exposed schema at \`/rest/v1/rpc/${fn.name}\`, and ${who} can call this one with text that ends up inside the SQL it executes. ${rights}`,
    impact:
      'A function like this is a remote SQL console for whoever finds it: reading, changing or deleting data is one request away.',
    why: 'Values have to reach dynamic SQL as parameters (`EXECUTE … USING`) or quoted — `format()` with `%I` for names and `%L` for values, or `quote_ident()` / `quote_literal()`. A function that executes the text it is given should not live in an exposed schema; if it exists for migrations, revoke EXECUTE from `anon` and `authenticated`.',
    references: [
      `${LINTER}0031_anon_dynamic_sql_function_executable`,
      'https://www.postgresql.org/docs/current/plpgsql-statements.html#PLPGSQL-STATEMENTS-EXECUTING-DYN',
    ],
  };
}

function analyzeDynamicSql(
  files: SqlFile[],
  revoked: ReturnType<typeof revokedRoles>,
  state?: MigrationState,
): Finding[] {
  const findings: Finding[] = [];
  for (const { path, content } of files) {
    for (const fn of parseFunctions(content)) {
      // Only the body that survives: a later CREATE OR REPLACE rewrote this one.
      const survives = state?.functions.get(fnKey(fn.schema, fn.name))?.body;
      if (state && (survives?.path !== path || survives.index !== fn.index)) continue;
      if (fn.language !== null && fn.language !== 'plpgsql') continue;
      const names = fn.params
        .filter((p) => isTextType(p.type))
        .flatMap((p) => (p.name ? [p.name, `$${p.pos}`] : [`$${p.pos}`]));
      if (names.length === 0) continue;
      const body = fn.body.toLowerCase();

      // One level of indirection is how most of these are written: build the string in a
      // variable, then execute the variable. Two passes catch a variable built from another.
      for (let pass = 0; pass < 2; pass++) {
        ASSIGNMENT.lastIndex = 0;
        let a: RegExpExecArray | null;
        while ((a = ASSIGNMENT.exec(body)) !== null) {
          const start = a.index + a[0].length;
          const expr = body.slice(start, statementEnd(body, start));
          if (!names.includes(a[1]!) && unsafeReference(expr, names)) names.push(a[1]!);
        }
      }

      EXECUTE.lastIndex = 0;
      let e: RegExpExecArray | null;
      while ((e = EXECUTE.exec(body)) !== null) {
        const start = e.index + e[0].length;
        const statement = fn.body.slice(start, statementEnd(body, start));
        if (!unsafeReference(cutAtKeyword(statement.toLowerCase(), ['using', 'into']), names)) {
          continue;
        }
        const roles = new Set([
          ...(revoked.byFunction.get(fn.name) ?? []),
          ...(revoked.bySchema.get(fn.schema ?? 'public') ?? []),
        ]);
        findings.push(
          dynamicSqlFinding(fn, path, content, fn.bodyStart + e.index, statement, roles),
        );
        break;
      }
    }
  }
  return findings;
}

// ─── Policies that trust what the user wrote about themselves ──────────────────────────────
//
// `user_metadata` (`raw_user_meta_data` in `auth.users`) is whatever the user last sent to
// `supabase.auth.updateUser({ data })`. A policy keyed on a role or a tenant stored there grants
// it to anyone who types it. `app_metadata` is the server-only twin and is fine.

const POLICY_HEAD =
  /\b(?:create|alter)\s+policy\s+("[^"]+"|\w+)\s+on\s+((?:"[^"]+"|\w+)\s*\.\s*)?("[^"]+"|\w+)/gi;
const USER_METADATA = /user_metadata|raw_user_meta_data/i;

function analyzeUserMetadataPolicies(files: SqlFile[], state?: MigrationState): Finding[] {
  const findings: Finding[] = [];
  const seen = new Set<string>();
  for (const { path, content } of files) {
    const text = blankComments(content);
    POLICY_HEAD.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = POLICY_HEAD.exec(text)) !== null) {
      const statement = text.slice(m.index, statementEnd(text, m.index));
      const hit = USER_METADATA.exec(statement);
      if (!hit) continue;
      const table = bareName(m[3]) ?? '';
      const policy = bareName(m[1]) ?? '';
      // Only a policy still in place at the end; a CREATE must be the version that survives.
      const key = policyKey(tableKey(m[2]?.replace(/\s*\.\s*$/, ''), table), policy);
      // An ALTER of a policy created before these files is still judged; a dropped one is not.
      if (state?.gone.has(key)) continue;
      if (state && /^create/i.test(m[0]) && !livePolicy(state, path, m.index)) continue;
      if (seen.has(`${table}/${policy}`)) continue;
      seen.add(`${table}/${policy}`);
      // Quote from the clause that holds the reference, so the evidence reads as SQL rather
      // than starting in the middle of the policy's name.
      const flat = statement.replace(/\s+/g, ' ');
      const at = flat.search(USER_METADATA);
      const clause = flat
        .slice(0, at)
        .search(/\b(?:using|with\s+check)\s*\((?![\s\S]*\b(?:using|with\s+check)\s*\()/i);
      const from = clause >= 0 ? clause : Math.max(0, at - 60);
      const quoted = flat.slice(from, from + 140).trim();
      findings.push({
        id: `rls_user_metadata_${table}`,
        es: {
          label: `Una política de \`${table}\` confía en \`user_metadata\`, que cada usuario puede editar`,
          exploit:
            'Cualquier usuario con sesión puede cambiar su propio `user_metadata` desde el navegador con `supabase.auth.updateUser({ data: { … } })`. Una política que concede acceso según un valor guardado ahí — un rol, un tenant, un plan — se lo concede a quien escriba ese valor.',
          impact: `Un usuario que se ponga \`role: admin\` (o el id de otro tenant) en sus metadatos pasa la política \`${policy}\`.`,
          why: 'Lee la autorización de `app_metadata`, que solo el servidor puede escribir, o de una tabla que los usuarios no pueden actualizar.',
        },
        label: `A policy on \`${table}\` trusts \`user_metadata\`, which each user can edit`,
        severity: 'high',
        check: 7,
        cwe: 'CWE-639',
        source: `${path}:${lineAt(content, m.index)}`,
        evidence: `policy ${m[1]} on ${table}: ${quoted}${from + 140 < flat.length ? '…' : ''}`,
        exploit:
          'Any signed-in user can change their own `user_metadata` from the browser with `supabase.auth.updateUser({ data: { … } })`. A policy that grants access based on a value stored there — a role, a tenant, a plan — grants it to whoever writes that value.',
        impact: `A user who sets \`role: admin\` (or another tenant’s id) in their own metadata passes the \`${policy}\` policy.`,
        why: 'Read authorization from `app_metadata`, which only the server can write, or from a table users cannot update.',
        references: [`${LINTER}0015_rls_references_user_metadata`],
        meta: { table },
      });
    }
  }
  return findings;
}

// ─── Views that read with their owner's rights ─────────────────────────────────────────────
//
// A view runs with the rights of whoever created it unless it says `security_invoker = true`
// (Postgres 15+). PostgREST serves a view in the exposed schema like a table, so the anon key
// reads through it every row the underlying RLS would have hidden.

const CREATE_VIEW =
  /\bcreate\s+(?:or\s+replace\s+)?(temp(?:orary)?\s+)?(?:recursive\s+)?view\s+((?:"[^"]+"|\w+)\s*\.\s*)?("[^"]+"|\w+)/gi;
const ALTER_VIEW =
  /\balter\s+view\s+(?:if\s+exists\s+)?((?:"[^"]+"|\w+)\s*\.\s*)?("[^"]+"|\w+)\s+set\s*\(([^)]*)\)/gi;

function invokerOn(options: string): boolean {
  const m = /security_invoker\s*(?:=\s*'?(\w+)'?)?/i.exec(options);
  return Boolean(m) && !/^(?:false|off|0|no)$/i.test(m?.[1] ?? 'true');
}

interface ViewDecl {
  name: string;
  path: string;
  line: number;
  readsAuthUsers: boolean;
  evidence: string;
}

function analyzeViews(files: SqlFile[], flagAll: boolean): Finding[] {
  const { views, invoker } = collectViews(files);
  const findings: Finding[] = [];
  for (const v of views.values()) {
    if (invoker.has(v.name)) continue;
    // `auth.users` exists only in Supabase, so this one needs no other evidence of the stack.
    if (v.readsAuthUsers) findings.push(viewExposesAuthUsers(v));
    else if (flagAll) findings.push(viewBypassesRls(v));
  }
  return findings;
}

/** The public views the migrations leave behind, and which of them run as the caller. */
function collectViews(files: SqlFile[]): { views: Map<string, ViewDecl>; invoker: Set<string> } {
  const views = new Map<string, ViewDecl>();
  const invoker = new Set<string>();
  for (const { path, content } of files) {
    const text = blankComments(content);
    let m: RegExpExecArray | null;
    CREATE_VIEW.lastIndex = 0;
    while ((m = CREATE_VIEW.exec(text)) !== null) {
      if (m[1]) continue; // a temporary view lives for one session and is never served
      const schema = bareName(m[2]);
      if (schema && schema !== 'public') continue;
      const name = bareName(m[3]) ?? '';
      const statement = text.slice(m.index, statementEnd(text, m.index));
      const head = statement.slice(m[0].length);
      const options = /^\s*(?:\([^)]*\)\s*)?with\s*\(([^)]*)\)/i.exec(head)?.[1] ?? '';
      if (invokerOn(options)) {
        invoker.add(name);
        continue;
      }
      invoker.delete(name);
      views.set(name, {
        name,
        path,
        line: lineAt(content, m.index),
        readsAuthUsers: /\bauth\s*\.\s*"?users"?\b/i.test(statement),
        evidence: statement.replace(/\s+/g, ' ').trim().slice(0, 140),
      });
    }
    ALTER_VIEW.lastIndex = 0;
    while ((m = ALTER_VIEW.exec(text)) !== null) {
      const schema = bareName(m[1]);
      if (schema && schema !== 'public') continue;
      if (invokerOn(m[3]!)) invoker.add(bareName(m[2]) ?? '');
    }
  }
  return { views, invoker };
}

function viewExposesAuthUsers(v: ViewDecl): Finding {
  return {
    id: `view_exposes_auth_users_${v.name}`,
    es: {
      label: `La vista \`${v.name}\` publica \`auth.users\` en la API`,
      exploit:
        'La vista se ejecuta con los derechos de quien la creó, que sí puede leer `auth.users`, y PostgREST la sirve como una tabla más del esquema expuesto. La clave anon del navegador lee a través de ella las cuentas de todos los usuarios.',
      impact:
        'Correos, teléfonos y metadatos de inicio de sesión de cada cuenta quedan legibles para cualquier visitante.',
      why: 'No expongas `auth.users`. Guarda lo que la app necesita mostrar en una tabla propia (por ejemplo `profiles`) con RLS, o crea la vista `with (security_invoker = true)` fuera del esquema `public`.',
    },
    label: `View \`${v.name}\` exposes \`auth.users\` through the API`,
    severity: 'critical',
    check: 6,
    cwe: 'CWE-200',
    source: `${v.path}:${v.line}`,
    evidence: v.evidence,
    exploit:
      'The view runs with the rights of whoever created it, who can read `auth.users`, and PostgREST serves it like any other table in the exposed schema. The anon key from the browser reads every user account through it.',
    impact: 'Every account’s email, phone and sign-in metadata becomes readable by any visitor.',
    why: 'Do not expose `auth.users`. Keep what the app needs to show in a table of its own (such as `profiles`) with RLS, or create the view `with (security_invoker = true)` outside the `public` schema.',
    references: [`${LINTER}0002_auth_users_exposed`],
  };
}

function viewBypassesRls(v: ViewDecl): Finding {
  return {
    id: `view_bypasses_rls_${v.name}`,
    es: {
      label: `La vista \`${v.name}\` lee sus tablas con los derechos de su dueño y se salta RLS`,
      exploit:
        'Una vista del esquema expuesto se ejecuta con los derechos de quien la creó salvo que se cree `with (security_invoker = true)`. PostgREST la sirve como una tabla, así que la clave anon lee a través de ella las filas que RLS habría ocultado en las tablas de origen.',
      why: 'Crea la vista con `security_invoker = true` (Postgres 15+) para que aplique el RLS de quien consulta, o sácala del esquema expuesto.',
    },
    label: `View \`${v.name}\` reads its tables with its owner’s rights, skipping RLS`,
    severity: 'high',
    check: 6,
    cwe: 'CWE-863',
    source: `${v.path}:${v.line}`,
    evidence: v.evidence,
    exploit:
      'A view in the exposed schema runs with the rights of whoever created it unless it is created `with (security_invoker = true)`. PostgREST serves it like a table, so the anon key reads through it the rows that RLS would have hidden in the underlying tables.',
    why: 'Create the view with `security_invoker = true` (Postgres 15+) so it applies the RLS of whoever queries it, or move it out of the exposed schema.',
    references: [`${LINTER}0010_security_definer_view`],
  };
}

/** True when the migration set uses the RLS model at all (so a table missing it is a real gap). */
function usesRlsModel(files: SqlFile[]): boolean {
  return files.some((f) =>
    /enable\s+row\s+level\s+security|create\s+policy|\bto\s+(anon|authenticated)\b/i.test(
      f.content,
    ),
  );
}

/**
 * Best-effort static analysis of Supabase/Postgres migrations. Flags permissive
 * `USING (true)` policies, SECURITY DEFINER functions, anon/public grants, functions that
 * execute SQL built from their text arguments, policies that read `user_metadata`, and views
 * that expose `auth.users` always;
 * flags tables created without RLS **only** when the app actually uses the RLS model
 * (`supabaseContext`, or the migrations reference RLS). A plain Prisma/Drizzle app whose
 * DB sits behind the server does not expose tables directly, so "no RLS" is not a finding.
 */
// ─── What the migrations leave behind ──────────────────────────────────────────────────────
//
// A migration history is a sequence of edits, and the database is what is left after the last
// one. Lovable alone writes hundreds of them, and most rewrite what an earlier one did: a policy
// is dropped and created again, a helper function is redefined, RLS is switched off to debug a
// query and back on two migrations later. Judging each statement on its own reported all of it.
// Measured on 27 public apps, an app got up to 1,500 findings this way, 15 of 27 "RLS switched
// off" tables turned it back on later, and about one open policy in five had already been
// dropped. So the statements are replayed in order — files by name, which for every migration
// tool is the order they apply in — and only what survives the last one is reported.

/**
 * A schema-qualified name: group 1 the schema when there is one, group 2 the name. Every form
 * the real tools emit: `ALTER TABLE ONLY "public"."profiles"` is what `pg_dump` writes, `IF
 * EXISTS` is what a defensive migration writes, and a quoted schema is what Supabase Studio
 * writes. Only the `public` schema is served by the API, so a table in another one (`core.x`)
 * is not read as a table called `core`, and is left out.
 */
const QNAME = '(?:(["\'`]?\\w+["\'`]?)\\s*\\.\\s*)?["\'`]?(\\w+)["\'`]?';
const CREATE_TABLE_Q = new RegExp(
  `\\bcreate\\s+(?:(?:global\\s+|local\\s+)?(?:temp|temporary)\\s+|unlogged\\s+)?table\\s+(?:if\\s+not\\s+exists\\s+)?${QNAME}`,
  'gi',
);
const DROP_TABLE_Q = /\bdrop\s+table\s+(?:if\s+exists\s+)?([^;]+)/gi;
/**
 * Turning protection off on a table that already has it is a decision someone made, and it is
 * the exact shape of "just disable RLS so the query works" — reported only when no later
 * migration turned it back on.
 */
const RLS_SWITCH = new RegExp(
  `\\balter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?${QNAME}\\s+(enable|disable)\\s+row\\s+level\\s+security`,
  'gi',
);
/** `EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t)` inside a loop. */
const RLS_LOOP =
  /\bexecute\s+format\s*\(\s*'alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:public\s*\.\s*)?%[Is]\s+enable\s+row\s+level\s+security/gi;
const CREATE_POLICY_Q = new RegExp(`\\bcreate\\s+policy\\s+("[^"]+"|\\w+)\\s+on\\s+${QNAME}`, 'gi');
/**
 * The policy name accepts a quoted string with spaces, because that is Supabase's own default:
 * the dashboard names policies things like `"Enable read access for all users"`.
 */
const DROP_POLICY_Q = new RegExp(
  `\\bdrop\\s+policy\\s+(?:if\\s+exists\\s+)?("[^"]+"|'[^']+'|\`[^\`]+\`|[\\w-]+)\\s+on\\s+(?:only\\s+)?${QNAME}`,
  'gi',
);
const RENAME_POLICY_Q = new RegExp(
  `\\balter\\s+policy\\s+("[^"]+"|\\w+)\\s+on\\s+${QNAME}\\s+rename\\s+to\\s+("[^"]+"|\\w+)`,
  'gi',
);
const DROP_FUNCTION_Q =
  /\bdrop\s+function\s+(?:if\s+exists\s+)?((?:"[^"]+"|\w+)\s*\.\s*)?("[^"]+"|\w+)/gi;
const ALTER_FUNCTION_Q =
  /\balter\s+function\s+((?:"[^"]+"|\w+)\s*\.\s*)?("[^"]+"|\w+)[^;]*?\bsecurity\s+(definer|invoker)\b/gi;
const GRANT_Q =
  /\bgrant\s+([\w, ]+?)\s+on\s+(?:table\s+)?(?:public\.)?["'`]?(\w+)["'`]?\s+to\s+(anon|public)\b/gi;
const REVOKE_Q =
  /\brevoke\s+(?:grant\s+option\s+for\s+)?[\w, ]+?\s+on\s+(?:table\s+)?(?:public\.)?["'`]?(\w+)["'`]?\s+from\s+(anon|public)\b/gi;

/** Where a statement is: the file, its offset in it, and the line a report points at. */
interface Spot {
  path: string;
  index: number;
  line: number;
  evidence: string;
}

/** What is left once every migration has run. */
export interface MigrationState {
  /** Public tables a migration created and none dropped, where each was created. */
  tables: Map<string, Spot>;
  /** RLS per table, as the last statement about it left it. */
  rls: Map<string, { on: boolean; spot: Spot }>;
  /** Policies still in place (`schema.table/policy`), each where its live version was created. */
  policies: Map<string, Spot>;
  /** Policies a migration dropped and none created again (`schema.table/policy`). */
  gone: Set<string>;
  /** Tables (`schema.table`) that lost a policy, at the last drop. */
  drops: Map<string, Spot>;
  /**
   * Functions as last defined (`schema.name`): whether they run as their owner, where that is
   * set, and where the body that survives was written.
   */
  functions: Map<string, { definer: boolean; spot: Spot; body?: { path: string; index: number } }>;
  /** Grants to anon or public still in place (`table/role`). */
  grants: Map<string, { privileges: string; table: string; role: string; spot: Spot }>;
}

function isPublic(schema: string | undefined): boolean {
  return !schema || bareName(schema) === 'public';
}

/** `public.orders`, `storage.objects`: policies on storage are policies too. */
const tableKey = (schema: string | undefined, table: string) =>
  `${(bareName(schema) ?? 'public').toLowerCase()}.${table.toLowerCase()}`;
const policyKey = (table: string, policy: string) => `${table}/${policy}`;
/** How a report names a table: bare in `public`, with its schema anywhere else. */
const shown = (key: string) => key.replace(/^public\./, '');
const fnKey = (schema: string | null | undefined, name: string) =>
  `${(schema ?? 'public').toLowerCase()}.${name.toLowerCase()}`;

/** The names a loop runs over: the quoted words in its `ARRAY[...]` or `IN (...)`. */
function loopNames(block: string): string[] | 'all' {
  if (/\bpg_tables\b|information_schema\s*\.\s*tables\b|\bpg_class\b/i.test(block)) return 'all';
  const names: string[] = [];
  for (const list of block.matchAll(/\barray\s*\[([^\]]*)\]|\bin\s*\(([^)]*)\)/gi)) {
    for (const q of (list[1] ?? list[2] ?? '').matchAll(/'([A-Za-z_]\w*)'/g)) {
      names.push(q[1]!.toLowerCase());
    }
  }
  return names;
}

/** The `DO $$ … $$` block around `index`, or the statement there when it is not in one. */
function enclosingBlock(text: string, index: number): string {
  const before = text.slice(0, index);
  const open = [...before.matchAll(/\bdo\s*(\$\w*\$)/gi)].pop();
  if (open) {
    const close = text.indexOf(open[1]!, open.index! + open[0].length);
    if (close > index) return text.slice(open.index!, close);
  }
  return text.slice(index, statementEnd(text, index));
}

/** One statement found in a file, and what it does to the state when its turn comes. */
interface ReplayEvent {
  index: number;
  apply: (state: MigrationState, spot: Spot) => void;
}

type Apply = (state: MigrationState, m: RegExpExecArray, spot: Spot, text: string) => void;

/** Every match of `re` in `text` becomes an event that runs `apply`. */
function on(re: RegExp, apply: Apply): (text: string) => ReplayEvent[] {
  return (text) => {
    const events: ReplayEvent[] = [];
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const found = m;
      events.push({ index: found.index, apply: (state, spot) => apply(state, found, spot, text) });
    }
    return events;
  };
}

const createTable: Apply = (state, m, spot) => {
  if (!isPublic(m[1]) || /\b(?:temp|temporary)\b/i.test(m[0])) return;
  // `'CREATE TABLE AS'` is a command tag, listed in an event trigger's `WHEN TAG IN (…)`. AS is
  // a reserved word: no table is called that without quotes.
  if (/[\s.]as["'`]?$/i.test(m[0])) return;
  const name = m[2]!.toLowerCase();
  if (!state.tables.has(name)) state.tables.set(name, spot);
};

const dropTable: Apply = (state, m) => {
  for (const item of m[1]!.split(',')) {
    const q = new RegExp(`^\\s*${QNAME}`).exec(item.replace(/\b(?:cascade|restrict)\b/gi, ''));
    if (!q || !isPublic(q[1])) continue;
    const name = q[2]!.toLowerCase();
    state.tables.delete(name);
    state.rls.delete(name);
    state.drops.delete(`public.${name}`);
    for (const key of [...state.policies.keys()]) {
      if (key.startsWith(`public.${name}/`)) state.policies.delete(key);
    }
  }
};

const switchRls: Apply = (state, m, spot) => {
  if (!isPublic(m[1])) return;
  state.rls.set(m[2]!.toLowerCase(), { on: m[3]!.toLowerCase() === 'enable', spot });
};

/** RLS enabled inside a loop over a list of tables, or over every table. */
const enableRlsInLoop: Apply = (state, m, spot, text) => {
  const names = loopNames(enclosingBlock(text, m.index));
  for (const name of names === 'all' ? [...state.tables.keys()] : names) {
    state.rls.set(name, { on: true, spot });
  }
};

const createPolicy: Apply = (state, m, spot) => {
  const key = policyKey(tableKey(m[2], m[3]!), bareName(m[1]) ?? '');
  state.policies.set(key, spot);
  state.gone.delete(key);
};

const dropPolicy: Apply = (state, m, spot) => {
  const table = tableKey(m[2], m[3]!);
  const key = policyKey(table, m[1]!.replace(/^["'`]|["'`]$/g, ''));
  state.policies.delete(key);
  state.gone.add(key);
  state.drops.set(table, spot);
};

const renamePolicy: Apply = (state, m) => {
  const table = tableKey(m[2], m[3]!);
  const from = policyKey(table, bareName(m[1]) ?? '');
  const spot = state.policies.get(from);
  if (!spot) return;
  state.policies.delete(from);
  state.policies.set(policyKey(table, bareName(m[4]) ?? ''), spot);
};

/** CREATE FUNCTION, read with the function parser rather than a single expression. */
function createdFunctions(text: string, content: string): ReplayEvent[] {
  return parseFunctions(content).map((fn) => ({
    index: fn.index,
    apply: (state, spot) => {
      // Point at the `SECURITY DEFINER` itself when there is one: that is the line to change.
      const own = /\bsecurity\s+definer\b/i.exec(text.slice(fn.index, fn.end));
      const where = own
        ? { ...spot, line: lineAt(content, fn.index + own.index), evidence: 'SECURITY DEFINER' }
        : spot;
      state.functions.set(fnKey(fn.schema, fn.name), {
        definer: fn.securityDefiner,
        spot: where,
        body: { path: spot.path, index: fn.index },
      });
    },
  }));
}

const dropFunction: Apply = (state, m) => {
  state.functions.delete(fnKey(bareName(m[1]), bareName(m[2]) ?? ''));
};

const alterFunction: Apply = (state, m, spot) => {
  const key = fnKey(bareName(m[1]), bareName(m[2]) ?? '');
  const body = state.functions.get(key)?.body;
  state.functions.set(key, { definer: m[3]!.toLowerCase() === 'definer', spot, body });
};

const grant: Apply = (state, m, spot) => {
  const table = m[2]!.toLowerCase();
  const role = m[3]!.toLowerCase();
  const privileges = m[1]!.replace(/\s+/g, ' ').trim();
  state.grants.set(`${table}/${role}`, { privileges, table: m[2]!, role, spot });
};

const revoke: Apply = (state, m) => {
  state.grants.delete(`${m[1]!.toLowerCase()}/${m[2]!.toLowerCase()}`);
};

/**
 * What reads the statements of a file. Events at the same position keep this order, so it is
 * part of the behaviour, not a matter of taste.
 */
const READERS: ((text: string, content: string) => ReplayEvent[])[] = [
  on(CREATE_TABLE_Q, createTable),
  on(DROP_TABLE_Q, dropTable),
  on(RLS_SWITCH, switchRls),
  on(RLS_LOOP, enableRlsInLoop),
  on(CREATE_POLICY_Q, createPolicy),
  on(DROP_POLICY_Q, dropPolicy),
  on(RENAME_POLICY_Q, renamePolicy),
  createdFunctions,
  on(DROP_FUNCTION_Q, dropFunction),
  on(ALTER_FUNCTION_Q, alterFunction),
  on(GRANT_Q, grant),
  on(REVOKE_Q, revoke),
];

/**
 * Every migration replayed in order: files by path, statements by position. What is left is
 * the database the migrations produce, which is what the rules judge.
 */
export function migrationState(files: SqlFile[]): MigrationState {
  const state: MigrationState = {
    tables: new Map(),
    rls: new Map(),
    policies: new Map(),
    gone: new Set(),
    drops: new Map(),
    functions: new Map(),
    grants: new Map(),
  };
  const ordered = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const { path, content } of ordered) {
    const text = blankComments(content);
    const events = READERS.flatMap((read) => read(text, content));
    events.sort((a, b) => a.index - b.index);
    for (const e of events) {
      const end = statementEnd(text, e.index);
      e.apply(state, {
        path,
        index: e.index,
        line: lineAt(content, e.index),
        evidence: text.slice(e.index, end).replace(/\s+/g, ' ').trim(),
      });
    }
  }
  return state;
}

/** True when the statement at `path`/`index` created the version of a policy that survives. */
function livePolicy(state: MigrationState | undefined, path: string, index: number): boolean {
  if (!state) return true;
  for (const spot of state.policies.values()) {
    if (spot.path === path && spot.index === index) return true;
  }
  return false;
}

function rlsTurnedOffFinding(name: string, path: string, line: number, evidence: string): Finding {
  return {
    id: `rls_turned_off_${name}`,
    es: {
      label: `Row Level Security se apaga en \`${name}\``,
      exploit:
        'En cuanto RLS se apaga, todas las políticas de la tabla dejan de aplicarse y la tabla entera queda legible — y a menudo escribible — por la API REST pública con la clave anon que viaja en el bundle del navegador.',
      impact: `Todas las filas de \`${name}\` quedan expuestas a cualquiera que abra el sitio y mire su tráfico de red. Si la tabla guarda datos de usuarios, es una fuga de datos en curso desde que se aplicó la migración.`,
      why: 'Desactivar RLS es el reflejo habitual cuando una consulta no devuelve filas, porque hace desaparecer el error. El error era la protección funcionando: el arreglo es una política que case con las filas previstas, por ejemplo `USING (auth.uid() = user_id)`.',
    },
    label: `Row Level Security is switched off on \`${name}\``,
    severity: 'critical',
    check: 6,
    cwe: 'CWE-863',
    source: `${path}:${line}`,
    evidence: evidence,
    exploit:
      'Once RLS is off, every policy on the table stops applying and the whole table is readable — and often writable — through the public REST API with the anon key that ships in the browser bundle.',
    impact: `Every row of \`${name}\` is exposed to anyone who opens the site and reads its network traffic. If the table holds user data, this is a live data leak for as long as the migration has been applied.`,
    why: 'Disabling RLS is the usual reflex when a query returns no rows, because it makes the error go away. The error was the protection working: the fix is a policy that matches the intended rows, such as `USING (auth.uid() = user_id)`.',
    references: ['https://supabase.com/docs/guides/database/postgres/row-level-security'],
    meta: { table: name },
  };
}

function policyDroppedFinding(name: string, path: string, line: number, evidence: string): Finding {
  return {
    id: `policy_dropped_${name}`,
    es: {
      label: `Se elimina una política de \`${name}\``,
      exploit:
        'Una tabla con RLS activada y sin políticas no casa con nada y se lo deniega a todo el mundo, lo que se lee como una app rota — y el siguiente paso habitual es desactivar RLS en lugar de volver a escribir la política.',
      why: 'Eliminar una política solo es seguro si queda otra que conceda el acceso que la aplicación necesita. Comprueba qué queda en la tabla antes de aplicar esto.',
    },
    label: `A policy is dropped from \`${name}\``,
    severity: 'medium',
    check: 6,
    cwe: 'CWE-863',
    source: `${path}:${line}`,
    evidence: evidence,
    exploit:
      'A table with RLS enabled and no policies matches nothing and denies everyone, which reads as a broken app — and the usual next step is to disable RLS rather than to write the policy back.',
    why: 'Dropping a policy is only safe when another one still grants the access the app needs. Check what remains on the table before applying this.',
    references: ['https://supabase.com/docs/guides/database/postgres/row-level-security'],
    meta: { table: name },
  };
}

function securityDefinerFinding(path: string, line: number): Finding {
  return {
    id: 'security_definer',
    es: {
      label: 'Una función se ejecuta como su propietario (`SECURITY DEFINER`)',
      exploit:
        'Una función SECURITY DEFINER se ejecuta con los privilegios de quien la definió, saltándose RLS. Si cualquiera puede llamarla y no está bien acotada, puede filtrar o modificar datos.',
      why: 'Revisa cada función SECURITY DEFINER: fija el `search_path`, valida las entradas y restringe quién puede ejecutarla.',
    },
    label: 'Function runs as its owner (`SECURITY DEFINER`)',
    severity: 'medium',
    check: 10,
    cwe: 'CWE-269',
    source: `${path}:${line}`,
    evidence: 'SECURITY DEFINER',
    exploit:
      'A SECURITY DEFINER function runs with the definer’s privileges, bypassing RLS. If callable by anyone and not carefully scoped, it can leak or modify data.',
    why: 'Review each SECURITY DEFINER function: pin `search_path`, validate inputs, and restrict who can execute it.',
    references: ['https://cwe.mitre.org/data/definitions/269.html'],
  };
}

function grantFinding(
  privileges: string,
  table: string,
  role: string,
  path: string,
  line: number,
  evidence: string,
): Finding {
  const writes = /\b(insert|update|delete|all)\b/i.test(privileges);
  return {
    id: `grant_anon_${table}`,
    es: {
      label: `La tabla \`${table}\` concede acceso ${writes ? 'de escritura ' : ''}al rol ${role}`,
      exploit: writes
        ? 'Conceder INSERT/UPDATE/DELETE a anon permite que cualquier visitante sin autenticar escriba en la tabla por la API REST pública, incluso con RLS activada si ninguna política WITH CHECK lo limita.'
        : 'Conceder privilegios de tabla al rol anon/public amplía lo que puede alcanzar un llamante sin autenticar.',
    },
    label: `Table \`${table}\` grants ${writes ? 'write ' : ''}access to the ${role} role`,
    severity: writes ? 'high' : 'medium',
    check: 6,
    cwe: 'CWE-863',
    source: `${path}:${line}`,
    evidence: evidence,
    exploit: writes
      ? 'Granting INSERT/UPDATE/DELETE to anon lets any unauthenticated visitor write to the table through the public REST API, even with RLS on if no WITH CHECK policy constrains it.'
      : 'Granting table privileges to the anon/public role widens what an unauthenticated caller can reach.',
    why: 'The anon and public roles are reachable by anyone with the public key. Grant table privileges deliberately and rely on RLS policies with `WITH CHECK` for writes.',
    references: ['https://supabase.com/docs/guides/database/postgres/row-level-security'],
  };
}

function missingRlsFinding(name: string, path: string, line: number): Finding {
  return {
    id: `rls_disabled_${name}`,
    es: {
      label: `La tabla \`${name}\` se crea sin Row Level Security`,
      evidence: `No se encontró ningún \`ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY\` en las migraciones`,
      exploit:
        'Con RLS desactivada, la tabla es accesible por la API pública usando la clave anon — cualquier visitante puede leer (y posiblemente escribir) sus filas.',
      why: 'Toda tabla con datos de usuarios debe activar RLS y añadir políticas acotadas al propietario. Sin RLS, las políticas no hacen nada.',
    },
    label: `Table \`${name}\` created without Row Level Security`,
    severity: 'high',
    check: 6,
    cwe: 'CWE-863',
    source: `${path}:${line}`,
    evidence: `No \`ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY\` found in the migrations`,
    exploit:
      'With RLS disabled, the table is reachable through the public API using the anon key — any visitor can read (and possibly write) its rows.',
    why: 'Every table with user data must enable RLS and add owner-scoped policies. Without RLS, policies do nothing.',
    references: [
      'https://supabase.com/docs/guides/database/postgres/row-level-security',
      'https://cwe.mitre.org/data/definitions/863.html',
    ],
    meta: { table: name },
  };
}

export function analyzeMigrations(
  files: SqlFile[],
  { supabaseContext = false }: { supabaseContext?: boolean } = {},
): Finding[] {
  const findings: Finding[] = [];
  const flagMissingRls = supabaseContext || usesRlsModel(files);
  const state = migrationState(files);

  for (const [name, { on, spot }] of state.rls) {
    if (!on) findings.push(rlsTurnedOffFinding(name, spot.path, spot.line, spot.evidence));
  }

  // A drop is a finding only when it left the table with no policy at all: one dropped and
  // created again, or replaced by another, changed nothing anyone needs to look at.
  for (const [table, spot] of state.drops) {
    const left = [...state.policies.keys()].some((k) => k.startsWith(`${table}/`));
    if (!left) {
      findings.push(policyDroppedFinding(shown(table), spot.path, spot.line, spot.evidence));
    }
  }

  for (const { definer, spot } of state.functions.values()) {
    if (definer) findings.push(securityDefinerFinding(spot.path, spot.line));
  }

  for (const g of state.grants.values()) {
    findings.push(
      grantFinding(
        g.privileges,
        g.table,
        g.role,
        g.spot.path,
        g.spot.line,
        g.spot.evidence.slice(0, 120),
      ),
    );
  }

  // In the order a reader meets them: by file, then line.
  const place = (f: Finding) => /^(.*):(\d+)$/.exec(f.source ?? '') ?? ['', f.source ?? '', '0'];
  findings.sort((a, b) => {
    const [, pa, la] = place(a);
    const [, pb, lb] = place(b);
    return pa! < pb! ? -1 : pa! > pb! ? 1 : Number(la) - Number(lb);
  });

  findings.push(...analyzeOpenPolicies(files, state));
  findings.push(...analyzeDynamicSql(files, revokedRoles(files), state));
  findings.push(...analyzeUserMetadataPolicies(files, state));
  findings.push(...analyzeViews(files, flagMissingRls));

  if (flagMissingRls) {
    for (const [name, spot] of state.tables) {
      // Switched off on purpose is the critical finding above; never enabled is this one.
      if (!state.rls.has(name)) findings.push(missingRlsFinding(name, spot.path, spot.line));
    }
  }

  return findings;
}
