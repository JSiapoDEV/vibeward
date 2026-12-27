// SQL migrations, judged by the database they leave behind.
// Synthetic data only: no real secrets, and nothing external is touched.

import { analyzeMigrations } from '../src/checks/migrations.js';
import { analyzeSupabaseExport, SUPABASE_AUDIT_SQL } from '../src/checks/supabase.js';
import { scanWriteMoment } from '../src/guard/moments.js';
import { scanFolder } from '../src/scanners/folder.js';
import type { Finding } from '../src/core/types.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, done } from './harness.js';

console.log('\n1. Migration analysis (RLS, permissive policy, SECURITY DEFINER)');
{
  const sql = [
    'create table public.profiles (id uuid primary key, user_id uuid);',
    'create table public.safe (id uuid);',
    'alter table public.safe enable row level security;',
    'create policy "open" on public.profiles for select using (true);',
    'create function f() returns void language sql security definer as $$ select 1 $$;',
  ].join('\n');
  const fs = analyzeMigrations([{ path: 'supabase/migrations/001.sql', content: sql }]);
  assert(
    fs.some((f) => f.id === 'rls_disabled_profiles'),
    'flags table created without RLS',
  );
  assert(!fs.some((f) => f.id === 'rls_disabled_safe'), 'does NOT flag a table that enabled RLS');
  assert(
    fs.some((f) => f.id === 'permissive_policy'),
    'flags USING (true) policy',
  );
  assert(
    fs.some((f) => f.id === 'security_definer'),
    'flags SECURITY DEFINER function',
  );
}

console.log('\n2. Migration RLS gating (no false positive on plain Prisma/Neon)');
{
  const prismaSql =
    'create table public."User" (id serial primary key);\ncreate table public."Item" (id serial primary key);';
  const noCtx = analyzeMigrations([
    { path: 'prisma/migrations/1_init/migration.sql', content: prismaSql },
  ]);
  assert(
    !noCtx.some((f) => f.id.startsWith('rls_disabled_')),
    'plain Prisma migrations => NO rls_disabled false positive (the inventario bug)',
  );

  const withCtx = analyzeMigrations([{ path: 'x.sql', content: prismaSql }], {
    supabaseContext: true,
  });
  assert(
    withCtx.some((f) => f.id.startsWith('rls_disabled_')),
    'with supabaseContext => still flags missing RLS',
  );

  const rlsSql = `${prismaSql}\nalter table public."User" enable row level security;`;
  const usesRls = analyzeMigrations([{ path: 'supabase/migrations/1.sql', content: rlsSql }]);
  assert(
    usesRls.some((f) => f.id === 'rls_disabled_item'),
    'when the migrations use RLS => flags the table that lacks it',
  );
  assert(
    !usesRls.some((f) => f.id === 'rls_disabled_user'),
    'does NOT flag the table that enabled RLS',
  );
}

console.log(
  '\n3. Migrations — SQL its caller writes, metadata its user writes, views that skip RLS',
);
{
  const run = (sql: string, supabaseContext = true) =>
    analyzeMigrations([{ path: 'supabase/migrations/0042.sql', content: sql }], {
      supabaseContext,
    });
  const ids = (sql: string, ctx = true) => run(sql, ctx).map((f) => f.id);
  const fn = (args: string, body: string, attrs = 'language plpgsql security definer') =>
    `create or replace function public.f(${args}) returns void ${attrs} as $$\nbegin\n${body}\nend;\n$$;`;

  // ── Dynamic SQL: each of these hands the caller a piece of the statement.
  const RISKY_DYNAMIC: [string, string][] = [
    [fn('query text', 'execute query;'), 'the whole statement is the argument (exec_sql)'],
    [
      fn('term text', "return query execute 'select * from docs where t = ''' || term || '''';"),
      'concatenated into the statement',
    ],
    [
      fn('tbl text, id text', "execute format('select * from %s where id = %L', tbl, id);"),
      'bound to %s in format()',
    ],
    [
      fn('id text, tbl text', "execute format('select * from %2$s where id = %1$L', id, tbl);"),
      'bound to %2$s by explicit position',
    ],
    [
      fn(
        'tag text',
        "declare q text;\nbegin\nq := 'delete from logs where tag = ' || tag;\nexecute q;",
      ),
      'built in a variable, then executed',
    ],
    [fn('text', 'execute $1;'), 'an unnamed parameter, referenced as $1'],
    [
      fn('tbl text', 'execute format($q$select * from %s$q$, tbl);'),
      'bound to %s in a dollar-quoted template',
    ],
    [fn('sql_text varchar(2000)', "execute concat('select ', sql_text);"), 'wrapped in concat()'],
  ];
  for (const [sql, why] of RISKY_DYNAMIC) {
    assert(ids(sql).includes('dynamic_sql_f'), `dynamic SQL flagged: ${why}`);
  }

  // ── The same shapes written safely. A detector that has never been shown these has not
  // been tested: every one is how the Postgres docs say to do it.
  const BENIGN_DYNAMIC: [string, string][] = [
    [
      fn('tbl text, id text', "execute format('select * from %I where id = %L', tbl, id);"),
      'format() with %I and %L',
    ],
    [
      fn('uid text', "execute 'select * from profiles where id = $1' into r using uid;"),
      'the value passed with USING',
    ],
    [
      fn('tbl text', "execute 'select count(*) from ' || quote_ident(tbl);"),
      'quote_ident() around the name',
    ],
    [
      fn('label text', "execute 'refresh materialized view stats';"),
      'a constant statement, the argument unused',
    ],
    [
      fn('query text', "select * from docs where body ilike '%' || query || '%';", 'language sql'),
      'a SQL-language function, which cannot run dynamic SQL',
    ],
    [
      fn('term text', 'return query select * from docs where t = term;', 'language plpgsql'),
      'static SQL with a variable, which Postgres binds as a parameter',
    ],
    [
      'create trigger on_signup after insert on auth.users for each row execute function public.handle_new_user();',
      'EXECUTE FUNCTION in a trigger',
    ],
    [fn('n integer', "execute 'select ' || n;"), 'a non-text argument cannot carry a statement'],
    [
      fn('query text', '-- execute query; was the old version\nperform 1;'),
      'EXECUTE inside a comment',
    ],
    [
      fn('tbl text', 'execute format($q$select * from %I where t = %L$q$, tbl, tbl);'),
      'a dollar-quoted template read spec by spec, as Supabase’s own examples write them',
    ],
    [
      'create or replace procedure app.make_partition(day text) language plpgsql as $$\nbegin\nexecute format($i$create table if not exists app."p_%1$s" (like app.p)$i$, day);\nend;\n$$;',
      'a PROCEDURE, which PostgREST never serves',
    ],
  ];
  for (const [sql, why] of BENIGN_DYNAMIC) {
    assert(!ids(sql).some((i) => i.startsWith('dynamic_sql_')), `not dynamic SQL: ${why}`);
  }

  // Who can call it decides how bad it is — read from the same migrations.
  const definer = run(fn('query text', 'execute query;'));
  assert(
    definer.find((f) => f.id === 'dynamic_sql_f')?.severity === 'critical',
    'SECURITY DEFINER callable by anon is critical',
  );
  const invoker = run(fn('query text', 'execute query;', 'language plpgsql'));
  assert(
    invoker.find((f) => f.id === 'dynamic_sql_f')?.severity === 'high',
    'SECURITY INVOKER is high: RLS still applies, the statement does not',
  );
  const revoked = run(
    `${fn('query text', 'execute query;')}\nrevoke execute on function public.f(text) from public, anon, authenticated;`,
  );
  assert(
    revoked.find((f) => f.id === 'dynamic_sql_f')?.severity === 'medium',
    'EXECUTE revoked from anon and authenticated drops it to medium',
  );
  const anonOnly = run(
    `${fn('query text', 'execute query;')}\nrevoke execute on function public.f(text) from anon;`,
  );
  assert(
    anonOnly.find((f) => f.id === 'dynamic_sql_f')?.severity === 'high',
    'revoked from anon only: every signed-in user can still call it',
  );
  const evidence = definer.find((f) => f.id === 'dynamic_sql_f');
  assert(
    evidence?.source === 'supabase/migrations/0042.sql:3' &&
      (evidence.evidence ?? '').startsWith('EXECUTE query') &&
      Boolean(evidence.es?.label),
    'points at the EXECUTE line, quotes it, and carries Spanish',
  );

  // ── Policies keyed on what the user can write about themselves.
  const RISKY_POLICY: [string, string][] = [
    [
      "create policy \"admins read all\" on public.orders for select using ((auth.jwt() -> 'user_metadata' ->> 'role') = 'admin');",
      'a role in user_metadata',
    ],
    [
      "alter policy tenant_rows on docs using (auth.jwt()->'user_metadata'->>'tenant_id' = tenant_id::text);",
      'a tenant in user_metadata, in ALTER POLICY',
    ],
    [
      "create policy staff on public.tickets for update using (exists (select 1 from auth.users u where u.id = auth.uid() and u.raw_user_meta_data->>'role' = 'staff'));",
      'raw_user_meta_data read from auth.users',
    ],
  ];
  for (const [sql, why] of RISKY_POLICY) {
    assert(
      ids(sql).some((i) => i.startsWith('rls_user_metadata_')),
      `user_metadata policy flagged: ${why}`,
    );
  }
  const BENIGN_POLICY: [string, string][] = [
    [
      "create policy admins on public.orders for select using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');",
      'app_metadata, which only the server writes',
    ],
    [
      "create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as $$\nbegin\ninsert into public.profiles (id, full_name) values (new.id, new.raw_user_meta_data->>'full_name');\nreturn new;\nend;\n$$;",
      'the signup trigger copying a display name — the most common use, and not a policy',
    ],
    [
      '-- never key a policy on user_metadata\ncreate policy own on public.notes for select using (auth.uid() = user_id);',
      'a comment that warns against it',
    ],
  ];
  for (const [sql, why] of BENIGN_POLICY) {
    assert(
      !ids(sql).some((i) => i.startsWith('rls_user_metadata_')),
      `not a user_metadata policy: ${why}`,
    );
  }
  const policy = run(RISKY_POLICY[0]![0]).find((f) => f.id === 'rls_user_metadata_orders');
  assert(
    policy?.severity === 'high' &&
      (policy.evidence ?? '').includes('user_metadata') &&
      Boolean(policy.es?.impact),
    'names the table, quotes the user_metadata part, carries Spanish',
  );

  // ── Views.
  assert(
    ids('create or replace view leaderboard as select * from scores;').includes(
      'view_bypasses_rls_leaderboard',
    ),
    'a view in public without security_invoker is flagged',
  );
  assert(
    ids('create view public.user_emails as select id, email from auth.users;').includes(
      'view_exposes_auth_users_user_emails',
    ),
    'a view over auth.users is flagged on its own',
  );
  assert(
    run('create view public.user_emails as select id, email from auth.users;', false).find(
      (f) => f.id === 'view_exposes_auth_users_user_emails',
    )?.severity === 'critical',
    'auth.users needs no other evidence of Supabase, and is critical',
  );
  const BENIGN_VIEW: [string, string][] = [
    [
      'create view public.my_orders with (security_invoker = true) as select * from orders;',
      'security_invoker = true',
    ],
    ['create view public.my_orders with (security_invoker) as select 1;', 'bare security_invoker'],
    ['create view private.stats as select count(*) from orders;', 'outside the exposed schema'],
    ['create temp view scratch as select 1;', 'a temporary view'],
    [
      'create view public.board as select * from scores;\nalter view public.board set (security_invoker = on);',
      'fixed later with ALTER VIEW',
    ],
    ['create materialized view public.daily as select 1;', 'a materialized view is another rule'],
  ];
  for (const [sql, why] of BENIGN_VIEW) {
    assert(!ids(sql).some((i) => i.startsWith('view_')), `view not flagged: ${why}`);
  }
  assert(
    !ids('create view report as select * from orders;', false).some((i) => i.startsWith('view_')),
    'a plain view in a project with no sign of the RLS model is not an accusation',
  );

  // The guard sees the same thing the moment the agent writes it.
  const written = scanWriteMoment({
    filePath: 'supabase/migrations/20261120_exec.sql',
    content: fn('query text', 'execute query;'),
  });
  assert(
    written.some((r) => r.id === 'dynamic_sql_f' && /USING/.test(r.instead)),
    'guard: an exec_sql helper is caught as it is written, with its own advice',
  );
  const inline = scanWriteMoment({
    filePath: 'scripts/setup.ts',
    content: `await sql\`${RISKY_POLICY[0]![0]}\``,
  });
  assert(
    inline.some((r) => r.id === 'rls_user_metadata_orders'),
    'guard: a policy inside another kind of file is still read',
  );
}

console.log('\n4. Open policies — what USING (true) lets through decides how bad it is');
{
  const open = (sql: string) =>
    analyzeMigrations([{ path: 'supabase/migrations/0007.sql', content: sql }]).filter(
      (f) => f.id === 'permissive_policy',
    );
  const severityOf = (sql: string) => open(sql).map((f) => f.severity);

  // Public reads: how Supabase's own examples publish content. Reported, never critical — a
  // blog must not fail a build. All four shapes appear in supabase/supabase's examples.
  const READS: [string, string][] = [
    [
      'create policy "Public profiles are viewable by everyone." on public.profiles for select using (true);',
      'the Supabase quickstart policy',
    ],
    [
      'create policy "read" on "public"."page" as permissive for select to anon, authenticated using (true);',
      'anon and authenticated, quoted schema',
    ],
    [
      'create policy "allow anybody to select all meetups" on public.meetups\n  as permissive\n  for select\n  using (true);',
      'over several lines, with "to" inside its name',
    ],
    ['create policy r on docs for select using ((true));', 'doubly parenthesised'],
  ];
  for (const [sql, why] of READS) {
    assert(
      JSON.stringify(severityOf(sql)) === '["medium"]',
      `public read is medium, not critical: ${why}`,
    );
  }
  const named = open(READS[2]![0])[0];
  assert(
    named?.label ===
      'Policy `allow anybody to select all meetups` lets anyone read every row of `meetups`' &&
      named.source === 'supabase/migrations/0007.sql:1' &&
      Boolean(named.es?.label),
    'names the policy and the table, says who and what, carries Spanish',
  );
  assert(
    open('create policy r on notes for select to authenticated using (true);')[0]?.label.includes(
      'any signed-in user',
    ) === true,
    'authenticated only reads as "any signed-in user"',
  );

  // Writes: every row rewritable by whoever the policy names. Critical, as before.
  const WRITES: [string, string][] = [
    ['create policy w on public.orders for update using (true);', 'UPDATE'],
    ['create policy d on public.orders for delete to anon using (true);', 'DELETE for anon'],
    ['create policy a on public.orders using (true);', 'no FOR, which Postgres reads as ALL'],
    [
      'create policy a on public.orders for all to authenticated using (true) with check (true);',
      'ALL for any signed-in user',
    ],
  ];
  for (const [sql, why] of WRITES) {
    assert(JSON.stringify(severityOf(sql)) === '["critical"]', `open write is critical: ${why}`);
  }

  // Nothing to report.
  const QUIET: [string, string][] = [
    [
      'create policy "allow auth admin to read user roles" on public.user_roles as permissive for select to supabase_auth_admin using (true);',
      'an internal role no visitor holds',
    ],
    ['create policy svc on public.jobs for all to service_role using (true);', 'service_role'],
    [
      'create policy narrow on public.orders as restrictive for select using (true);',
      'RESTRICTIVE, which only narrows the others',
    ],
    [
      'create policy own on public.notes for select using (auth.uid() = user_id);',
      'an owner condition',
    ],
    [
      'create policy contact on public.messages for insert to anon with check (true);',
      'an open INSERT: a contact form, not a leak',
    ],
    [
      '-- create policy old on public.orders for update using (true);\nselect 1;',
      'a policy in a comment',
    ],
  ];
  for (const [sql, why] of QUIET) {
    assert(open(sql).length === 0, `not an open policy: ${why}`);
  }

  // The old pattern searched 240 characters past one policy into the next and reported the
  // first one's line. Each policy now ends at its own semicolon.
  const pair = open(
    'create policy own on public.notes for select using (auth.uid() = user_id);\ncreate policy w on public.notes for update using (true);',
  );
  assert(
    pair.length === 1 && pair[0]!.source === 'supabase/migrations/0007.sql:2',
    'an owner-scoped policy is not blamed for the open one after it',
  );

  // The live-database export says the same thing, from pg_policies.
  const exported = (permissive_policies: unknown[]) =>
    analyzeSupabaseExport({ vibeward_audit: { permissive_policies } }).filter(
      (f) => f.id === 'permissive_policy',
    );
  assert(
    exported([{ table: 'posts', policy: 'read', cmd: 'SELECT', roles: ['public'] }])[0]
      ?.severity === 'medium',
    'export: a public SELECT is medium',
  );
  assert(
    exported([{ table: 'orders', policy: 'w', cmd: 'UPDATE', roles: ['authenticated'] }])[0]
      ?.severity === 'critical',
    'export: an open UPDATE is critical',
  );
  assert(
    exported([{ table: 'jobs', policy: 'svc', cmd: 'ALL', roles: ['service_role'] }]).length === 0,
    'export: an internal role is not reported',
  );
  assert(
    exported([{ table: 'orders', policy: 'open' }])[0]?.severity === 'critical',
    'export from the older query, with no command: read as the worst case it claimed',
  );
  assert(
    SUPABASE_AUDIT_SQL.includes("cmd <> 'INSERT'") &&
      SUPABASE_AUDIT_SQL.includes("permissive = 'PERMISSIVE'"),
    'the export query no longer reads every INSERT policy as open',
  );

  // The guard's advice follows the severity.
  const readAdvice = scanWriteMoment({
    filePath: 'supabase/migrations/0007.sql',
    content: READS[0]![0],
  }).find((r) => r.id === 'permissive_policy');
  assert(
    /meant to be public/.test(readAdvice?.instead ?? ''),
    'guard: a public read is told when it is fine, not told to rewrite it',
  );
}

console.log('\n5. Migrations are judged by what they leave behind');
{
  // A migration Bolt set aside never ran: what it would have done is not in the database.
  const dir = mkdtempSync(join(tmpdir(), 'vibeward-discarded-'));
  const view = 'CREATE OR REPLACE VIEW user_emails AS SELECT u.id, u.email FROM auth.users u;';
  mkdirSync(join(dir, '.bolt', 'supabase_discarded_migrations'), { recursive: true });
  mkdirSync(join(dir, 'supabase', 'migrations'), { recursive: true });
  writeFileSync(join(dir, '.bolt', 'supabase_discarded_migrations', '001.sql'), view);
  writeFileSync(join(dir, 'supabase', 'migrations', '002.sql'), view);
  const read = scanFolder(dir, null).migrations.map((m) => m.path.split(/[\\/]/).join('/'));
  assert(
    !read.some((p) => p.includes('discarded')) && read.includes('supabase/migrations/002.sql'),
    'a discarded Bolt migration is not read as the schema; the same SQL in supabase/migrations is',
  );
  rmSync(dir, { recursive: true, force: true });
}
{
  // `supabase test db` runs supabase/tests/ against the local database it starts. A pgTAP test
  // switches RLS off to set up the case it checks; the project never sees it.
  const dir = mkdtempSync(join(tmpdir(), 'vibeward-pgtap-'));
  const off = 'CREATE TABLE notes (id uuid);\nALTER TABLE notes DISABLE ROW LEVEL SECURITY;';
  const open = 'CREATE POLICY "anyone" ON notes FOR UPDATE TO anon USING (true);';
  const pgtap = (sql: string) =>
    `BEGIN;\nSELECT plan(1);\n${sql}\nSELECT * FROM finish();\nROLLBACK;`;
  for (const sub of ['supabase/tests', 'docs']) mkdirSync(join(dir, sub), { recursive: true });
  writeFileSync(join(dir, 'supabase', 'tests', 'notes_rls.test.sql'), pgtap(off));
  // Not every file there is a test: one that runs no plan is SQL like any other.
  writeFileSync(join(dir, 'supabase', 'tests', 'seed.sql'), open);
  // A setup script kept in docs/ is often what someone ran in the SQL editor: still read.
  writeFileSync(join(dir, 'docs', 'setup.sql'), open);
  const read = scanFolder(dir, null).migrations.map((m) => m.path.split(/[\\/]/).join('/'));
  assert(
    !read.includes('supabase/tests/notes_rls.test.sql'),
    'a pgTAP test in supabase/tests is not read as the schema',
  );
  assert(read.includes('supabase/tests/seed.sql'), 'SQL there that runs no test plan still is');
  assert(read.includes('docs/setup.sql'), 'SQL kept in docs/ is still read');
  const trigger = `CREATE EVENT TRIGGER lock_new_tables ON ddl_command_end
    WHEN TAG IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
    EXECUTE FUNCTION public.lock_new_table();`;
  assert(
    !analyzeMigrations([{ path: 'supabase/migrations/1.sql', content: trigger }], {
      supabaseContext: true,
    }).some((f) => f.id.startsWith('rls_disabled')),
    "an event trigger's 'CREATE TABLE AS' tag is not a table called AS",
  );
  assert(
    scanWriteMoment({ filePath: 'supabase/tests/notes_rls.test.sql', content: pgtap(off) })
      .length === 0,
    'guard: writing a pgTAP test is not a risky change to the database',
  );
  // The guard is handed absolute paths. Only the project's own supabase/ folder decides.
  const outer = '/home/me/supabase/tests/my-app/supabase/migrations/2_notes.sql';
  assert(
    scanWriteMoment({ filePath: outer, content: open }).length > 0,
    'guard: a migration is read even when a folder above the project is called supabase/tests',
  );
  assert(
    scanWriteMoment({
      filePath: `/home/me/my-app/supabase/tests/notes.test.sql`,
      content: pgtap(open),
    }).length === 0,
    "guard: the project's own pgTAP test, by absolute path, is still skipped",
  );
  // A project kept inside a folder called supabase/tests: its own SQL is under that folder too.
  for (const [file, content] of [
    ['db/migrations/001.sql', open],
    ['prisma/migrations/20240101/migration.sql', off],
    ['schema.sql', open],
    ['src/lib/setup.ts', `await sql\`${open}\`;`],
  ] as const) {
    assert(
      scanWriteMoment({ filePath: `/home/me/supabase/tests/my-app/${file}`, content }).length > 0,
      `guard: a project inside a folder called supabase/tests is read (${file})`,
    );
  }
  rmSync(dir, { recursive: true, force: true });
}
{
  // Every name below is invented. Files are given out of order on purpose: they apply by name.
  const run = (...sql: string[]) =>
    analyzeMigrations(
      sql.map((content, i) => ({ path: `supabase/migrations/00${i + 1}.sql`, content })).reverse(),
      { supabaseContext: true },
    );
  const ids = (fs: Finding[]) => fs.map((f) => f.id);
  const table = 'CREATE TABLE notes (id uuid primary key, owner uuid);';
  const on = 'ALTER TABLE notes ENABLE ROW LEVEL SECURITY;';
  const off = 'ALTER TABLE notes DISABLE ROW LEVEL SECURITY;';

  assert(
    !ids(run(table + on, off, on)).includes('rls_turned_off_notes'),
    'RLS switched off and back on later: nothing to report',
  );
  const stillOff = run(table + on, off);
  assert(
    ids(stillOff).includes('rls_turned_off_notes') &&
      stillOff.find((f) => f.id === 'rls_turned_off_notes')?.source ===
        'supabase/migrations/002.sql:1',
    'switched off in the last word about it: reported where it was switched off',
  );
  assert(
    !ids(stillOff).includes('rls_disabled_notes'),
    'and not also as a table created without RLS',
  );

  const open = 'CREATE POLICY "all notes" ON notes FOR ALL TO authenticated USING (true);';
  const drop = 'DROP POLICY IF EXISTS "all notes" ON notes;';
  const own =
    'CREATE POLICY "own notes" ON notes FOR ALL TO authenticated USING (auth.uid() = owner);';
  assert(
    !ids(run(table + on + open, drop + own)).includes('permissive_policy'),
    'an open policy a later migration dropped is not reported',
  );
  const reopened = run(table + on + open, drop + open);
  assert(
    reopened.filter((f) => f.id === 'permissive_policy').length === 1 &&
      reopened.find((f) => f.id === 'permissive_policy')?.source ===
        'supabase/migrations/002.sql:1',
    'dropped and created again: reported once, at the version that is live',
  );
  assert(
    !ids(run(table + on + own, drop + own)).some((id) => id.startsWith('policy_dropped')),
    'a policy dropped and created again is not a dropped policy',
  );
  assert(
    ids(run(table + on + own, 'DROP POLICY "own notes" ON notes;')).includes(
      'policy_dropped_notes',
    ),
    'a table left with no policy at all is',
  );
  assert(
    ids(analyzeMigrations([{ path: 'x.sql', content: 'DROP POLICY "p" ON notes;' }])).includes(
      'policy_dropped_notes',
    ),
    'and the guard, reading one new migration, still sees a drop nothing replaces',
  );

  const fn = (mode: string) =>
    `CREATE OR REPLACE FUNCTION is_admin() RETURNS boolean LANGUAGE plpgsql ${mode} AS $$ begin return true; end $$;`;
  assert(
    run(fn('SECURITY DEFINER'), fn('SECURITY DEFINER'), fn('SECURITY DEFINER')).filter(
      (f) => f.id === 'security_definer',
    ).length === 1,
    'a function redefined three times is one function',
  );
  assert(
    !ids(run(fn('SECURITY DEFINER'), fn('SECURITY INVOKER'))).includes('security_definer'),
    'redefined as SECURITY INVOKER: no longer runs as its owner',
  );
  assert(
    !ids(run(fn('SECURITY DEFINER'), 'DROP FUNCTION IF EXISTS is_admin();')).includes(
      'security_definer',
    ),
    'dropped: gone',
  );

  const loop = `CREATE TABLE a (id int); CREATE TABLE b (id int);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['a','b'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;`;
  assert(
    !ids(run(loop)).some((id) => id.startsWith('rls_disabled_')),
    'RLS enabled in a loop over the table names counts',
  );
  const everyTable = `CREATE TABLE a (id int); CREATE TABLE b (id int);
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.tablename);
  END LOOP;
END $$;`;
  assert(
    !ids(run(everyTable)).some((id) => id.startsWith('rls_disabled_')),
    'and so does a loop over every table in public',
  );
  assert(
    !ids(
      run(
        'CREATE SCHEMA core; CREATE TABLE core.users (id int);',
        'CREATE POLICY p ON x USING (auth.uid() = id);',
      ),
    ).some((id) => id.startsWith('rls_disabled_')),
    'a table in another schema is not read as a table called core, and is not served by the API',
  );
  assert(
    ids(run('CREATE POLICY "public files" ON storage.objects FOR DELETE USING (true);')).includes(
      'permissive_policy',
    ),
    'an open policy on storage.objects is still reported',
  );
  assert(
    !ids(
      run(table + on + 'GRANT INSERT ON notes TO anon;', 'REVOKE INSERT ON notes FROM anon;'),
    ).some((id) => id.startsWith('grant_anon_')),
    'a grant to anon revoked later is not reported',
  );

  const unsafe = `CREATE OR REPLACE FUNCTION find(q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN EXECUTE 'select * from notes where body = ''' || q || ''''; END $$;`;
  const safe = `CREATE OR REPLACE FUNCTION find(q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN EXECUTE 'select * from notes where body = $1' USING q; END $$;`;
  assert(
    ids(run(unsafe)).some((id) => id.startsWith('dynamic_sql_')) &&
      !ids(run(unsafe, safe)).some((id) => id.startsWith('dynamic_sql_')),
    'SQL built from the caller is reported until a later version passes it with USING',
  );
}

done();
