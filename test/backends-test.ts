// Supabase and Firebase: the export, the data API, the sign-up settings, the probe prompt.
// Synthetic data only: no real secrets, and nothing external is touched.

import { analyzeMigrations } from '../src/checks/migrations.js';
import {
  analyzeSupabaseExport,
  authSettingsFindings,
  parseAuthSettings,
  parseOpenApiRpcs,
  rpcFindings,
  parseOpenApiTables,
  graphqlIntrospectionFinding,
} from '../src/checks/supabase.js';
import {
  extractFirebaseConfig,
  firebaseStorageFinding,
  firebaseTarget,
} from '../src/checks/firebase.js';
import { buildPending } from '../src/reporters/pending.js';
import { assert, done } from './harness.js';

console.log('\n1. Supabase export analysis (paste-this JSON)');
{
  const json = {
    vibeward_audit: {
      tables_without_rls: [{ table: 'users' }],
      permissive_policies: [{ table: 'orders', policy: 'open' }],
      security_definer_functions: [{ function: 'admin_fn' }],
    },
  };
  const fs = analyzeSupabaseExport(json);
  assert(
    fs.some((f) => f.id === 'rls_disabled_users'),
    'finds RLS-disabled table from export',
  );
  assert(
    fs.some((f) => f.id === 'permissive_policy'),
    'finds permissive policy from export',
  );
  assert(
    fs.some((f) => f.id === 'security_definer'),
    'finds SECURITY DEFINER from export',
  );
}

console.log('\n2. PostgREST table enumeration (OpenAPI)');
{
  const doc = JSON.stringify({
    paths: { '/': {}, '/agents': {}, '/submolts': {}, '/rpc/do_thing': {} },
    definitions: { agents: {}, owners: {} },
  });
  const tables = parseOpenApiTables(doc);
  assert(
    ['agents', 'owners', 'submolts'].every((t) => tables.includes(t)),
    'enumerates tables from paths + definitions (custom names, not a fixed list)',
  );
  assert(
    !tables.includes('rpc/do_thing') && !tables.includes(''),
    'skips rpc endpoints and the root path',
  );
  assert(parseOpenApiTables('not json').length === 0, 'a non-JSON body yields no tables');
}

console.log('\n3. Firebase config + open-bucket finding');
{
  const cfg = extractFirebaseConfig(
    `const c={apiKey:"AIza${'a'.repeat(35)}",projectId:"demo-app",storageBucket:"demo-app.appspot.com"}`,
  );
  assert(cfg?.projectId === 'demo-app', 'extracts Firebase projectId');
  assert(cfg?.storageBucket === 'demo-app.appspot.com', 'extracts Firebase storageBucket');
  assert(
    extractFirebaseConfig('const c={projectId:"demo-app"}') === null,
    'no Firebase API key => no config (avoids false positives)',
  );
  const sf = firebaseStorageFinding('demo-app.appspot.com');
  assert(
    sf.id === 'firebase_storage_open' && sf.cwe === 'CWE-863',
    'builds a storage-open finding',
  );
}

console.log('\n4. GraphQL introspection + anon write grants');
{
  const g = graphqlIntrospectionFinding('https://x.supabase.co');
  assert(
    g.id === 'graphql_introspection' && g.severity === 'medium',
    'builds a GraphQL-introspection finding',
  );
  const fs = analyzeMigrations([
    { path: '002.sql', content: 'grant select, insert on public.leads to anon;' },
  ]);
  assert(
    fs.some((f) => f.id === 'grant_anon_leads' && f.severity === 'high'),
    'flags a write grant to the anon role',
  );
}

console.log('\n5. The probe prompt names what it is about to touch');
{
  // A confirmation that says "about to actively probe https://theirsite.com" is a
  // confirmation people click through, because the URL is the one they just typed. The one
  // worth reading names the backend they did not know was there.
  assert(
    firebaseTarget({ databaseURL: 'https://p-default-rtdb.firebaseio.com/' }) ===
      'https://p-default-rtdb.firebaseio.com',
    'the declared database URL wins, without its trailing slash',
  );
  assert(
    firebaseTarget({ projectId: 'p' }).includes('p-default-rtdb'),
    'a bare projectId resolves to the RTDB address the probe will actually request',
  );
  assert(
    firebaseTarget({ storageBucket: 'p.appspot.com' }).includes('p.appspot.com'),
    'a storage-only config names the bucket endpoint',
  );
  assert(firebaseTarget({}).length > 0, 'and an empty config still says something');
}

console.log('\n6. Supabase from outside — who can sign up, and which functions anyone can call');
{
  // The shape Supabase Auth's source declares for GET /settings.
  const settings = (over: Record<string, unknown> = {}, external: Record<string, unknown> = {}) =>
    JSON.stringify({
      external: { anonymous_users: false, email: true, phone: false, google: true, ...external },
      disable_signup: false,
      mailer_autoconfirm: false,
      phone_autoconfirm: false,
      sms_provider: '',
      saml_enabled: false,
      ...over,
    });
  const P = 'https://abc.supabase.co';
  const ids = (body: string) =>
    authSettingsFindings(parseAuthSettings(body)!, P)
      .map((f) => f.id)
      .join(',');
  assert(
    ids(settings()) === '',
    'the default — open sign-up with email confirmation — is not a finding',
  );
  assert(
    ids(settings({}, { anonymous_users: true })) === 'supabase_anonymous_signins',
    'anonymous sign-ins: anyone becomes authenticated',
  );
  assert(
    ids(settings({ mailer_autoconfirm: true })) === 'supabase_signup_autoconfirm',
    'unverified email sign-ups',
  );
  assert(
    ids(settings({ phone_autoconfirm: true })) === '',
    'phone auto-confirm with phone sign-up off is nothing',
  );
  assert(
    ids(settings({ phone_autoconfirm: true }, { phone: true })) === 'supabase_signup_autoconfirm',
    'phone auto-confirm with phone sign-up on is the same finding',
  );
  assert(
    ids(settings({ disable_signup: true, mailer_autoconfirm: true }, { anonymous_users: true })) ===
      '',
    'sign-ups closed: neither applies',
  );
  const anon = authSettingsFindings(
    parseAuthSettings(settings({}, { anonymous_users: true }))!,
    P,
  )[0]!;
  assert(
    anon.severity === 'medium' && anon.why.includes('is_anonymous') && !!anon.es?.why,
    'the advice names the is_anonymous claim, in both languages',
  );
  assert(
    parseAuthSettings('{"message":"Invalid API key"}') === null,
    'an error body is not read as settings',
  );
  assert(parseAuthSettings('<html></html>') === null, 'nor is HTML');

  const openapi = JSON.stringify({
    definitions: { notes: {}, profiles: {} },
    paths: {
      '/': {},
      '/notes': {},
      '/rpc/exec_sql': {},
      '/rpc/get_feed': {},
      '/rpc/execute_sql': {},
    },
  });
  assert(
    parseOpenApiRpcs(openapi).join(',') === 'exec_sql,execute_sql,get_feed',
    'the callable functions are listed',
  );
  assert(
    parseOpenApiRpcs('not json').length === 0,
    'and nothing from a body that is not the document',
  );
  const rpcs = rpcFindings(parseOpenApiRpcs(openapi), P);
  assert(
    rpcs.map((f) => f.id).join(',') === 'rpc_runs_sql_exec_sql,rpc_runs_sql_execute_sql',
    'only the ones named like they run SQL are findings',
  );
  assert(
    rpcs[0]!.severity === 'high' &&
      rpcs[0]!.why.includes('revoke execute on function public.exec_sql'),
    'high, and the fix is the exact revoke',
  );
  for (const benign of [
    'get_sql_report',
    'query_posts',
    'search',
    'execute_payment',
    'sqlite_version',
  ]) {
    assert(rpcFindings([benign], P).length === 0, `not named like it runs SQL: ${benign}`);
  }

  const pending = buildPending({ scanned: [], rpcs: ['get_feed', 'exec_sql'] });
  assert(
    pending[0]?.id === 'review_public_rpcs' &&
      pending[0].files.join() === 'rpc/get_feed,rpc/exec_sql'.split(',').sort().join(),
    'every callable function becomes one review item',
  );
}

done();
