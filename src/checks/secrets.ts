import { createHmac } from 'node:crypto';
import type { Finding, Severity, SupabaseConfig } from '../core/types.js';

interface SecretPattern {
  id: string;
  label: string;
  severity: Severity;
  check: number;
  cwe: string;
  regex: RegExp;
  why: string;
  exploit: string;
  references: string[];
  /**
   * Returns extra evidence fields, or null to discard the match (e.g. an anon JWT). `text` is
   * the whole file or bundle the match came from.
   */
  validate?: (match: string, text: string) => Record<string, string> | null;
  /**
   * Spanish prose for `--lang es`. Required rather than optional: a new pattern that ships
   * without a translation should fail to compile, not fail silently in a client's report.
   * Evidence is masked key material, so it is never translated.
   */
  es: { label: string; why: string; exploit: string };
}

const CWE_798 = 'https://cwe.mitre.org/data/definitions/798.html';
const BUNDLE_EXPLOIT =
  'The key ships in the client JavaScript, so anyone can open the page source, copy it, and call the provider as you — no authentication needed.';
const BUNDLE_EXPLOIT_ES =
  'La clave viaja en el JavaScript del cliente, así que cualquiera puede abrir el código de la página, copiarla y llamar al proveedor haciéndose pasar por ti — sin autenticarse.';

/**
 * The same preamble for a key found in the project's files rather than in a served bundle. A
 * folder scan used to tell people their `.env` "ships in the client JavaScript", which is the
 * one thing a `.env` is for not doing.
 */
const SOURCE_EXPLOIT =
  "The key is written into the project's files, so anyone who gets the code — the repository, a fork, a copied folder — gets the key.";
const SOURCE_EXPLOIT_ES =
  'La clave está escrita en los archivos del proyecto, así que quien tenga el código —el repositorio, un fork, una carpeta copiada— tiene la clave.';

/** A Supabase JWT encodes its role in the base64url payload. service_role bypasses RLS. */
function decodeJwtRole(jwt: string): string | null {
  try {
    const payload = jwt.split('.')[1];
    if (!payload) return null;
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: string;
    };
    return json.role ?? null;
  } catch {
    return null;
  }
}

/**
 * The secret the Supabase CLI signs a local stack's keys with: `supabase start` uses it and
 * `supabase status` prints it. Anyone can mint a key with it, so the key itself is no secret.
 * What matters is the server it is sent to.
 */
const SUPABASE_DEMO_JWT_SECRET = 'super-secret-jwt-token-with-at-least-32-characters-long';

/** The CLI's demo keys, `iss: supabase-demo`: signed with the published secret above. */
function isSupabaseDemoKey(jwt: string): boolean {
  const [header, payload, signature] = jwt.split('.');
  if (!header || !payload || !signature) return false;
  const expected = createHmac('sha256', SUPABASE_DEMO_JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return expected === signature;
}

/**
 * Every address a text sets, whatever it is called: a quoted URL (a `createClient` argument, a
 * branch of a ternary, an object's `url:`), the value of any setting (`API_EXTERNAL_URL=`,
 * `url: https://…` in YAML), and any address on the CLI's API port, 54321. A link in prose or
 * in a comment sets nothing, and is not read.
 */
const URL_SPOTS = [
  /["'`](https?:\/\/[^\s"'`]+)/g,
  /[\w.-]["'`]?\s*[:=]\s*(https?:\/\/[^\s"'`,)]+)/g,
  /(https?:\/\/[^\s"'`/]+:54321)(?![\d])/g,
];

/**
 * An address read from the environment (`process.env.SUPABASE_URL`, `Deno.env.get('API_URL')`):
 * the server is whatever the deployment sets, and the text cannot say which.
 */
const URL_FROM_ENV =
  /\b(?:process\.env|import\.meta\.env)(?:\.|\[\s*["'`])\w*(?:URL|URI|HOST|ENDPOINT)|\b(?:env(?:\.get)?|getenv|environ(?:\.get)?)\(\s*["'`]\w*(?:URL|URI|HOST|ENDPOINT)|\benviron\[\s*["'`]\w*(?:URL|URI|HOST|ENDPOINT)/i;

/** This machine, or the CLI's own containers reaching each other (`kong`, `supabase_kong_x`). */
const LOCAL_SUPABASE_HOST =
  /^(?:localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1\]|host\.docker\.internal|kong|supabase_kong_[\w-]+)$/i;

/** A project Supabase hosts: it signs with a secret of its own and refuses the demo keys. */
const HOSTED_SUPABASE_HOST = /\.supabase\.(?:co|in)$/i;

/**
 * Whether a demo key found in `text` can only reach a Supabase that is fine with it: the local
 * stack `supabase start` set up, or a hosted project, which turns the key away. A server
 * anywhere else that trusts the published secret — `supabase start` run on a VPS — gives anyone
 * full access, and a text that names no server, or takes it from the environment, leaves that
 * open. So every address the text sets has to be one of those two, not just the one that looks
 * like Supabase's: a remote one in the other branch of a ternary is where the key goes in
 * production.
 */
function demoKeyGoesNowhere(text: string): boolean {
  if (URL_FROM_ENV.test(text)) return false;
  const hosts: string[] = [];
  for (const spot of URL_SPOTS) {
    for (const m of text.matchAll(spot)) {
      const host = URL.canParse(m[1]!) ? new URL(m[1]!).hostname : null;
      if (host) hosts.push(host);
    }
  }
  return (
    hosts.length > 0 &&
    hosts.every((h) => LOCAL_SUPABASE_HOST.test(h) || HOSTED_SUPABASE_HOST.test(h))
  );
}

function mask(s: string): string {
  if (s.length <= 12) return `${s.slice(0, 3)}…`;
  return `${s.slice(0, 8)}…${s.slice(-4)}`;
}

/**
 * Shaped like a key a machine generated, not like text a person wrote.
 *
 * Measured on 27 public apps built with Lovable, v0 and Bolt, the vendor prefixes alone were
 * not enough: `sk-` matched URL slugs in a sitemap (`sk-coffee-ltd-limassol`), `re_` matched
 * foreign-key names (`re_sale_items_user_id_fkey`), and `sk-ant-` matched invented keys in
 * tests (`sk-ant-abcdefghijklmnopqrstuvwxyz0123456789`). A generated key is none of those:
 *
 * - it has letters and digits — the chance that 20 random base-62 characters hold no digit is
 *   under 3%, and the keys checked here are far longer than 20;
 * - in a base-62 alphabet (`mixedCase`), it has upper- and lower-case letters;
 * - it holds no run a person typed: six characters in a row (`abcdef`, `123456`) or one repeated;
 * - it carries no stand-in word (`your`, `example`, `xxxx`, `<…>`, `${…}`).
 *
 * `body` is the key without its vendor prefix.
 */
export function generatedKey(body: string, { mixedCase = true } = {}): boolean {
  if (body.length < 16) return false;
  if (!/\d/.test(body) || !/[A-Za-z]/.test(body)) return false;
  if (mixedCase && (!/[a-z]/.test(body) || !/[A-Z]/.test(body))) return false;
  return !typedByHand(body);
}

/** Words that stand in for a key in documentation, examples and tests. */
const STAND_IN =
  /your|example|sample|placeholder|dummy|changeme|replace|insert|x{4}|\.\.\.|<|\$\{|\*{3}/i;

/**
 * Written by a person, whatever its format: a run of six (`abcdef`, `123456`, `000000`) or a
 * stand-in word. Checked on every vendor key, including the fixed-length ones — a test file's
 * `ghp_SECRET000000000000000000` has the exact shape of a GitHub token. The chance that a run
 * of six turns up in a random 36-character key is about one in thirty million.
 */
export function typedByHand(value: string): boolean {
  if (STAND_IN.test(value)) return true;
  let run = 1;
  let same = 1;
  for (let i = 1; i < value.length; i++) {
    run = value.charCodeAt(i) === value.charCodeAt(i - 1) + 1 ? run + 1 : 1;
    same = value[i] === value[i - 1] ? same + 1 : 1;
    if (run >= 6 || same >= 6) return true;
  }
  return false;
}

/**
 * Names that stand for a server rather than name one: the domains reserved for documentation
 * and tests (RFC 2606, RFC 6761), and, wider than those RFCs, a name with `example` as one of
 * its labels, in the languages vibeward reads (`exemplo`, `ejemplo`) — what docs and tests write
 * for the part they do not know (`db.example.supabase.co`). A connection string pointing at one
 * is an example.
 */
export const RESERVED_HOST =
  /(?:^|\.)(?:example|exemplo|ejemplo)\.|\.(?:test|example|invalid|localhost)$/i;

/**
 * The addresses reserved for documentation: 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24
 * (RFC 5737) and 2001:db8::/32 (RFC 3849). No server answers at one.
 */
const DOCUMENTATION_ADDRESS = /^(?:192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$|^2001:0?db8:/i;

/** `key` with its prefix cut off, or null when the rest is not shaped like a generated key. */
function keyAfter(prefix: RegExp, key: string, mixedCase = true): string | null {
  const body = key.replace(prefix, '');
  return generatedKey(body, { mixedCase }) ? body : null;
}

/**
 * A signed JWT: HS256, the smallest signature in use, is 32 bytes — 43 base64url characters.
 * A shorter third part is a JWT someone wrote by hand for a test, and no server accepts it.
 */
function signedJwt(jwt: string): boolean {
  return (jwt.split('.')[2]?.length ?? 0) >= 43;
}

/** Words that say a password is not the real one. */
const STAND_IN_MARKS = new Set(
  (
    'your yours example sample placeholder dummy fake fixture synthetic redacted changeme ' +
    'change replace insert enter here tu su seu sua votre dein ihr'
  ).split(' '),
);

/** Words a stand-in password is written with besides those (`your-db-password`). */
const STAND_IN_FILLER = new Set(
  (
    'my the db database postgres postgresql pg mysql mongo mongodb redis user username admin ' +
    'root app password passwd pass pwd pw secret secure strong super long very key token value ' +
    'me goes and of to for with at least characters chars senha contraseña contrasena clave ' +
    'passwort segredo secreto mot de passe aqui hier ici only test testing local dev ci mock'
  ).split(' '),
);

/**
 * How `word` splits into stand-in words (`yourdbpassword` → your, db, password): `null` when it
 * does not, `'mark'` when one of the words says it is a stand-in, `'filler'` when none does.
 */
function standInWords(word: string): 'mark' | 'filler' | null {
  // reach[i]: whether the first i letters split — -1 no, 0 with filler only, 1 with a mark.
  const reach = [0, ...Array<number>(word.length).fill(-1)];
  for (let end = 1; end <= word.length; end++) {
    for (let start = 0; start < end; start++) {
      if (reach[start]! < 0) continue;
      const part = word.slice(start, end);
      if (STAND_IN_MARKS.has(part)) reach[end] = 1;
      else if (STAND_IN_FILLER.has(part) || /^x+$/.test(part)) {
        reach[end] = Math.max(reach[end]!, reach[start]!);
      }
    }
  }
  const at = reach[word.length]!;
  return at === 1 ? 'mark' : at === 0 ? 'filler' : null;
}

/**
 * A password written to stand for one: nothing but stand-in words, one of them saying so —
 * `YOUR_DB_PASSWORD`, `synthetic-password`, `fixture-secret`. A word inside a longer password
 * does not count, and neither does a digit: `ChangeMe2024!` and `Yourstruly-2025` are what a
 * person sets, and a weak password on a real server is a worse finding, not a false one.
 */
function standInPassword(password: string): boolean {
  // A stand-in is short: the longest default named in publicServer is 44 characters. The cap
  // also bounds the word split, which is cubic in the length of a word.
  if (password.length > 64) return false;
  let plain = password;
  try {
    plain = decodeURIComponent(password);
  } catch {
    // Not percent-encoded: read it as written.
  }
  if (/\d/.test(plain)) return false;
  const words = plain
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-zñ]+/)
    .filter(Boolean);
  const splits = words.map(standInWords);
  return splits.length > 0 && splits.every((s) => s !== null) && splits.includes('mark');
}

/**
 * Whether `ref` could be a Supabase project ref: every project gets 20 random lowercase letters,
 * so a run of one letter, or a few letters repeated (`bbbb…`, `abcdabcd…`), is a test's.
 */
function supabaseRef(ref: string): boolean {
  return /^[a-z]{20}$/.test(ref) && new Set(ref).size >= 5 && !typedByHand(ref);
}

/**
 * A host no database answers at: the word docs write for one (`host`), or a Supabase project
 * whose ref is not one (`db.abcd.supabase.co`).
 */
function standInHost(host: string): boolean {
  const name = host.replace(/[:/?].*$/, '').toLowerCase();
  if (/^(?:host|hostname)(?:\.|$)/.test(name)) return true;
  const ref = /^(?:db\.)?([^.]+)\.supabase\.co$/.exec(name)?.[1];
  return ref !== undefined && !supabaseRef(ref);
}

/** The name or address in a connection string's host part, without brackets, port or path. */
function serverName(hostPart: string): string {
  return (/^\[([^\]]+)\]/.exec(hostPart)?.[1] ?? hostPart.replace(/[:/?#].*$/, '')).toLowerCase();
}

/**
 * A server anyone could try: a public IP address, or a name with a dot that is not reserved,
 * not made up and not a local network's (`.local`, `.internal`, `.lan`, `.home.arpa`). A one-word
 * name (`db`, `postgres`) resolves only inside the network that defined it, a container's.
 *
 * A stand-in on such a server is not a stand-in. `root:example` is the password in the official
 * database images' examples, and `your-super-secret-and-long-postgres-password` the one in the
 * self-hosted Supabase's: a server that kept either is open to anyone who read the docs.
 */
function publicServer(hostPart: string): boolean {
  const host = serverName(hostPart);
  if (DOCUMENTATION_ADDRESS.test(host)) return false;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (host.includes(':')) return !/^(?:::1?$|f[cd]|fe[89ab])/.test(host);
  if (!host.includes('.')) return false;
  if (RESERVED_HOST.test(host) || standInHost(host)) return false;
  return !/\.(?:local|localdomain|internal|lan|home\.arpa)$/.test(host);
}

/** A user no database has: one or two characters, or Supabase's pooler user with a made-up ref. */
function standInUser(user: string): boolean {
  const ref = /^postgres\.(.+)$/.exec(user)?.[1];
  return user.length <= 2 || (ref !== undefined && !supabaseRef(ref));
}

/**
 * A password of one or two characters with a host that is made up (`user:pw@host`,
 * `…@db.abcd.supabase.co`), or with a made-up user on a server no one outside can reach
 * (`postgres://u:p@db`), or a single character for both, which is how a test spells a login
 * anywhere (`u:p@`, `a:a@`): what a test writes to exercise a parser. Otherwise a short password
 * on a public server is not enough — `pg:pg` there is the worst kind there is.
 */
function standInLogin(user: string, password: string, host: string): boolean {
  if (password.length > 2) return false;
  if (user.length === 1 && password.length === 1) return true;
  return standInHost(host) || (standInUser(user) && !publicServer(host));
}

/**
 * Supabase's pooler finds the project in the user name, `postgres.<ref>`. A ref that is not one
 * (`postgres.abcd`, `postgres.YOUR-PROJECT-REF`) reaches no database, whatever the password.
 */
function madeUpTenant(user: string, hostPart: string): boolean {
  const ref = /^postgres\.(.+)$/.exec(user)?.[1];
  return (
    ref !== undefined && !supabaseRef(ref) && /\.pooler\.supabase\.com$/.test(serverName(hostPart))
  );
}

/**
 * A value written as a stand-in or filled in later, never a literal credential. The words
 * "password" and "secret" count in the languages their readers write them in
 * (`postgres://usuario:senha@host`).
 */
const TEMPLATED =
  /\$\{|\{\{|^\$[A-Za-z_]|^<[^>]*>$|^\[[^\]]*\]$|^%s$|^\*+$|^x{3,}$|^(?:password|passwd|pass|pwd|secret|changeme|senha|contrase[ñn]a|clave|passwort|segredo|secreto)$|your[-_]?pass/i;

const JWT_RE = /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
// New-format Supabase keys (2025+): sb_publishable_ is public; sb_secret_ bypasses RLS.
const SB_PUBLISHABLE_RE = /\bsb_publishable_[A-Za-z0-9_-]{20,}\b/;
const SB_SECRET_RE = /\bsb_secret_[A-Za-z0-9_-]{20,}\b/;

export const SECRET_PATTERNS: SecretPattern[] = [
  {
    id: 'supabase_service_role',
    es: {
      label: 'Clave service_role de Supabase en el cliente',
      exploit:
        'La clave service_role está en el bundle del cliente. Cualquiera puede extraerla y atacar la API REST/GraphQL de Supabase con privilegios totales, saltándose todas las políticas RLS — leer, modificar o borrar cualquier tabla.',
      why: 'Es la exposición más peligrosa que existe. Da acceso total a la base de datos a cualquiera que vea la página, sin importar tus reglas de seguridad. Rótala hoy.',
    },
    label: 'Supabase service_role key in the client',
    severity: 'critical',
    check: 6,
    cwe: 'CWE-798',
    regex: new RegExp(JWT_RE.source, 'g'),
    validate: (match, text) =>
      decodeJwtRole(match) === 'service_role' &&
      signedJwt(match) &&
      !(isSupabaseDemoKey(match) && demoKeyGoesNowhere(text))
        ? { role: 'service_role' }
        : null,
    exploit:
      'The service_role key is in the client bundle. Anyone can extract it and hit the Supabase REST/GraphQL API with full privileges, bypassing every RLS policy — read, modify or delete any table.',
    why: 'This is the single most dangerous exposure possible. It grants total database access to anyone who views the page, regardless of your security rules. Rotate it today.',
    references: [
      CWE_798,
      'https://supabase.com/docs/guides/api/api-keys',
      'https://nvd.nist.gov/vuln/detail/CVE-2025-48757',
    ],
  },
  {
    id: 'supabase_secret_key',
    es: {
      label: 'Clave secreta de Supabase (sb_secret_) en el cliente',
      exploit:
        'sb_secret_ es la clave de servicio en el formato nuevo: se salta todas las políticas RLS. Quien lea el bundle obtiene lectura, escritura y borrado totales sobre la base de datos por la API REST/GraphQL.',
      why: 'La exposición más peligrosa posible: acceso total a la base de datos al margen de tus políticas. Rótala ya y mantenla solo en el servidor.',
    },
    label: 'Supabase secret key (sb_secret_) in the client',
    severity: 'critical',
    check: 6,
    cwe: 'CWE-798',
    regex: new RegExp(SB_SECRET_RE.source, 'g'),
    validate: (match) => (keyAfter(/^sb_secret_/, match) ? {} : null),
    exploit:
      'sb_secret_ is the new-format service key: it bypasses every RLS policy. Anyone who reads the bundle gets full read/write/delete on the database through the REST/GraphQL API.',
    why: 'The most dangerous exposure possible — total database access regardless of your policies. Rotate it now and keep it server-side only.',
    references: [
      CWE_798,
      'https://supabase.com/docs/guides/api/api-keys',
      'https://nvd.nist.gov/vuln/detail/CVE-2025-48757',
    ],
  },
  {
    id: 'stripe_secret',
    es: {
      label: 'Clave secreta o restringida de Stripe en producción',
      exploit:
        'Con esta clave un atacante puede crear cobros, emitir reembolsos a sus propias tarjetas y leer tus registros de clientes y de pagos por la API de Stripe.',
      why: 'Una clave secreta de Stripe filtrada puede vaciar dinero y exponer datos de pago. No debe salir nunca del servidor. Rótala de inmediato.',
    },
    label: 'Stripe live secret / restricted key',
    severity: 'critical',
    check: 2,
    cwe: 'CWE-798',
    // Live only. Test mode is the rule below, because it is a different problem: one moves
    // real money and the other cannot, and announcing both as "critical — can drain money"
    // is simply wrong about one of them. Found scanning a real site that shipped both, where
    // the test key was described in the same words as the live one beside it.
    regex: /\b(sk|rk)_live_[A-Za-z0-9]{20,}\b/g,
    validate: (match) => (keyAfter(/^[sr]k_live_/, match) ? {} : null),
    exploit:
      'With this key an attacker can create charges, issue refunds to their own cards and read your customer and payment records via the Stripe API.',
    why: 'A leaked Stripe secret key can drain money and expose payment data. It must never leave the server. Rotate it immediately.',
    references: [CWE_798, 'https://stripe.com/docs/keys'],
  },
  {
    id: 'stripe_test_secret',
    es: {
      label: 'Clave secreta de Stripe en modo de prueba',
      exploit:
        'Quien la lea puede usar la API de Stripe en modo de prueba de tu cuenta: leer los clientes, los pagos y los productos de prueba, y crear cobros falsos que ensucian tus datos.',
      why: 'Una clave de test no mueve dinero real, así que esto no es una emergencia. Sí son dos cosas: los datos de prueba de tu cuenta quedan legibles, y sobre todo el patrón — una clave secreta llegó al bundle del navegador, y el mismo camino de despliegue es el que lleva la de producción. Sácala del cliente y comprueba que la `sk_live_` no viajó por la misma ruta.',
    },
    label: 'Stripe test secret / restricted key',
    severity: 'medium',
    check: 2,
    cwe: 'CWE-798',
    regex: /\b(sk|rk)_test_[A-Za-z0-9]{20,}\b/g,
    validate: (match) => (keyAfter(/^[sr]k_test_/, match) ? {} : null),
    exploit:
      'Anyone reading the bundle can drive your Stripe account in test mode: read test customers, payments and products, and create fake charges that pollute your data.',
    why: 'A test key moves no real money, so this is not an emergency. It is two things: your test-mode data is readable, and — the part that matters — a secret key reached the browser bundle at all. The same deploy path carries the live one. Move it server-side and check that the `sk_live_` key did not travel the same way.',
    references: [CWE_798, 'https://stripe.com/docs/keys'],
  },
  {
    id: 'openai_key',
    es: {
      label: 'Clave de API de OpenAI',
      exploit:
        'Cualquiera puede usar esta clave para ejecutar modelos en tu cuenta hasta agotar tu cuota o tu límite de facturación.',
      why: 'Las claves de OpenAI filtradas han generado facturas de miles de dólares. Revócala y genera una nueva.',
    },
    label: 'OpenAI API key',
    severity: 'critical',
    check: 2,
    cwe: 'CWE-798',
    // `sk-ant-` is Anthropic's and `sk-or-` is OpenRouter's; both have their own rule. Without
    // the lookahead every Anthropic key was reported twice, once under the wrong vendor.
    regex: /\bsk-(?!ant-|or-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/g,
    validate: (match) =>
      keyAfter(/^sk-(?:proj-|svcacct-|admin-)?/, match) ? { key: mask(match) } : null,
    exploit:
      'Anyone can use this key to run models on your account until your quota or billing limit is hit.',
    why: 'Leaked OpenAI keys have run up bills of thousands of dollars. Revoke and regenerate.',
    references: [CWE_798],
  },
  {
    id: 'openrouter_key',
    es: {
      label: 'Clave de API de OpenRouter',
      exploit:
        'Cualquiera puede usar esta clave para llamar a cualquier modelo de OpenRouter con tu saldo, hasta agotarlo.',
      why: 'Revócala en openrouter.ai/settings/keys y crea una nueva.',
    },
    label: 'OpenRouter API key',
    severity: 'critical',
    check: 2,
    cwe: 'CWE-798',
    regex: /\bsk-or-v1-[A-Za-z0-9]{40,}\b/g,
    validate: (match) => (keyAfter(/^sk-or-v1-/, match, false) ? { key: mask(match) } : null),
    exploit:
      'Anyone can use this key to call any OpenRouter model on your credits until they run out.',
    why: 'Revoke it at openrouter.ai/settings/keys and create a new one.',
    references: [CWE_798, 'https://openrouter.ai/docs/api-reference/authentication'],
  },
  {
    id: 'anthropic_key',
    es: {
      label: 'Clave de API de Anthropic',
      exploit: 'Cualquiera puede gastar contra tu cuenta de Anthropic usando esta clave.',
      why: 'Gasto no autorizado contra tu cuenta. Revócala en la consola.',
    },
    label: 'Anthropic API key',
    severity: 'critical',
    check: 2,
    cwe: 'CWE-798',
    regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
    validate: (match) => (keyAfter(/^sk-ant-(?:[a-z]+\d\d-)?/, match) ? {} : null),
    exploit: 'Anyone can spend against your Anthropic account using this key.',
    why: 'Unauthorized spend against your account. Revoke it in the console.',
    references: [CWE_798],
  },
  {
    id: 'google_api_key',
    es: {
      label: 'Clave de API de Google',
      exploit:
        'Sin restricciones de dominio o IP, cualquiera puede llamar a las APIs de Google habilitadas (Maps, Gemini, etc.) a tu costa.',
      why: 'Restringe la clave por referrer y por API en la consola de Google Cloud, o rótala.',
    },
    label: 'Google API key',
    severity: 'high',
    check: 2,
    cwe: 'CWE-798',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    exploit:
      'Without domain/IP restrictions, anyone can call the enabled Google APIs (Maps, Gemini, etc.) at your cost.',
    why: 'Restrict the key by referrer and API in Google Cloud Console, or rotate it.',
    references: [CWE_798, 'https://cloud.google.com/docs/authentication/api-keys'],
  },
  {
    id: 'aws_access_key',
    es: {
      label: 'Access Key ID de AWS',
      exploit:
        'Junto con su secreto, da acceso programático a tu cuenta de AWS — datos, cómputo y facturación.',
      why: 'Desactiva la clave en IAM de inmediato y rota cualquier secreto emparejado.',
    },
    label: 'AWS Access Key ID',
    severity: 'critical',
    check: 2,
    cwe: 'CWE-798',
    regex: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g,
    exploit:
      'Combined with its secret, this grants programmatic access to your AWS account — data, compute and billing.',
    why: 'Disable the key in IAM immediately and rotate any paired secret.',
    references: [CWE_798],
  },
  {
    id: 'github_token',
    es: {
      label: 'Token de GitHub',
      exploit:
        'Este token da acceso por API a tus repositorios, posiblemente privados, con el alcance con el que se emitió.',
      why: 'Revócalo en Settings → Developer settings.',
    },
    label: 'GitHub token',
    severity: 'critical',
    check: 2,
    cwe: 'CWE-798',
    regex: /\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g,
    exploit:
      'This token grants API access to your repositories, potentially private ones, at the scope it was issued with.',
    why: 'Revoke it in Settings → Developer settings.',
    references: [CWE_798],
  },
  {
    id: 'slack_token',
    es: {
      label: 'Token de Slack',
      exploit:
        'Un token de Slack puede leer y publicar mensajes, listar usuarios y canales, y extraer datos del workspace según el alcance concedido.',
      why: 'Revócalo en los ajustes de la app de Slack y rótalo.',
    },
    label: 'Slack token',
    severity: 'high',
    check: 2,
    cwe: 'CWE-798',
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    // Slack issues numbers and a random tail (`xoxb-<digits>-<digits>-<alnum>`); a test's
    // `xoxb-test-token` is words.
    validate: (match) => (keyAfter(/^xox[baprs]-/, match, false) ? {} : null),
    exploit:
      'A Slack token can read and post messages, list users and channels, and exfiltrate workspace data at its granted scope.',
    why: 'Revoke it in the Slack app settings and rotate.',
    references: [CWE_798],
  },
  {
    id: 'db_connection_string',
    es: {
      label: 'Cadena de conexión a base de datos con credenciales',
      exploit:
        'Una cadena de conexión completa lleva dentro el host, el usuario y la contraseña de la base de datos — quien la lea puede conectarse directamente y leer o modificar la base entera.',
      why: 'Muévela a una variable de entorno del servidor y rota la credencial. No debe llegar nunca al cliente ni al repositorio.',
    },
    label: 'Database connection string with credentials',
    severity: 'critical',
    check: 1,
    cwe: 'CWE-798',
    regex:
      /\b(postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss):\/\/[^\s:'"]+:[^\s@'"]+@[^\s/'"]+/gi,
    validate: (match) => {
      if (/:(your|password|pass|user)@/i.test(match)) return null;
      // Documentation and templates write a stand-in where the password goes: `<PASSWORD>`,
      // `[YOUR-PASSWORD]`, `${POSTGRES_PASSWORD}`, `$DB_PASS`. Found in 5 of the 5 connection
      // strings reported as critical across 27 public apps; none of them held a password.
      const parts = /^[^:]+:\/\/([^:]*):(.*)@([^@]*)$/.exec(match);
      if (parts && [parts[1], parts[2], parts[3]].some((p) => TEMPLATED.test(p!))) return null;
      // No URL has `[`, `]`, `|`, `^` or `\` in its user name. Those make a regular expression or
      // a syntax line (`postgres://user[:password]@host|localhost`), quoted to check or explain
      // a connection string, not one.
      if (parts && /[[\]|^\\]/.test(parts[1]!)) return null;
      // Nor a `|` in its host: what follows one is the next cell of a table or the next
      // alternative, and the host is what comes before it.
      const hostPart = parts ? parts[3]!.split('|')[0]! : (/@([^@]*)$/.exec(match)?.[1] ?? '');
      // A host starts with a letter, a digit or `[` (IPv6). `#g` is the end of a sed command
      // that redacts connection strings, quoted in a README: a pattern, not a database.
      if (!/^[A-Za-z0-9[]/.test(hostPart)) return null;
      if (parts && standInLogin(parts[1]!, parts[2]!, hostPart)) return null;
      if (parts && madeUpTenant(parts[1]!, hostPart)) return null;
      // A password made of stand-in words, on a server no one outside can reach. On a public
      // one it is a default someone kept (see publicServer).
      if (parts && standInPassword(parts[2]!) && !publicServer(hostPart)) return null;
      if (RESERVED_HOST.test(hostPart.replace(/[:/?].*$/, ''))) return null;
      if (DOCUMENTATION_ADDRESS.test(serverName(hostPart))) return null;
      // A database on this machine — the dev container, the test database — is reachable only
      // from here. Its password is a local convenience, not a credential anyone outside holds.
      const host = /^\[?([^\]:/?\s'"]+)/.exec(hostPart)?.[1]?.toLowerCase() ?? '';
      if (/^(localhost|127(?:\.\d+){3}|0\.0\.0\.0|::1|host\.docker\.internal)$/.test(host))
        return null;
      return { snippet: mask(match) };
    },
    exploit:
      'A full connection string embeds the database host, user and password — anyone reading it can connect directly and read or modify the entire database.',
    why: 'Move it to a server-side environment variable and rotate the credential. It must never reach the client or the repo.',
    references: [CWE_798],
  },
  {
    id: 'resend_key',
    es: {
      label: 'Clave de API de Resend',
      exploit:
        'Cualquiera puede enviar correo desde tu dominio verificado — phishing o spam a tu costa.',
      why: 'Rótala.',
    },
    label: 'Resend API key',
    severity: 'high',
    check: 2,
    cwe: 'CWE-798',
    regex: /\bre_[A-Za-z0-9_]{20,}\b/g,
    validate: (match) => (keyAfter(/^re_/, match) ? {} : null),
    exploit: 'Anyone can send email from your verified domain — phishing or spam at your cost.',
    why: 'Rotate it.',
    references: [CWE_798],
  },
  {
    id: 'sendgrid_key',
    es: {
      label: 'Clave de API de SendGrid',
      exploit: 'Se puede enviar correo no autorizado desde tu cuenta de SendGrid.',
      why: 'Rótala.',
    },
    label: 'SendGrid API key',
    severity: 'high',
    check: 2,
    cwe: 'CWE-798',
    regex: /\bSG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/g,
    exploit: 'Unauthorized email can be sent from your SendGrid account.',
    why: 'Rotate it.',
    references: [CWE_798],
  },
  {
    id: 'twilio_sid',
    es: {
      label: 'Account SID de Twilio',
      exploit:
        'Junto con su auth token, permite enviar SMS y hacer llamadas a tu costa. Confirma que el auth token no esté también expuesto.',
      why: 'Rota las credenciales y confirma que el auth token no esté también en el bundle.',
    },
    label: 'Twilio Account SID',
    severity: 'high',
    check: 2,
    cwe: 'CWE-798',
    regex: /\bAC[a-f0-9]{32}\b/g,
    exploit:
      'With its paired auth token, this can send SMS and place calls at your cost. Confirm the auth token is not also exposed.',
    why: 'Rotate credentials and confirm the auth token is not in the bundle too.',
    references: [CWE_798],
  },
  {
    id: 'private_key_block',
    es: {
      label: 'Bloque de clave privada (PEM)',
      exploit:
        'Una clave privada en el código del cliente se puede usar para suplantar tu servicio, descifrar tráfico o firmar en tu nombre.',
      why: 'Cualquier clave privada expuesta debe darse por comprometida y sustituirse.',
    },
    label: 'Private key block (PEM)',
    severity: 'critical',
    check: 3,
    cwe: 'CWE-321',
    // The header alone is code that handles keys — stripping it, prepending it, documenting it.
    // A key has a body: base64 right after the header, past newlines (real or `\n`-escaped),
    // quotes and `+` of a string split across lines, and an optional `Proc-Type:` header.
    regex:
      /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----(?:\\[rn]|[\s"'`+,]){0,40}(?:[A-Za-z-]+: [^\n\\]*(?:\\n|\n)+)*[A-Za-z0-9+/]{40,}/g,
    exploit:
      'A private key in client code can be used to impersonate your service, decrypt traffic or sign as you.',
    why: 'Any exposed private key must be treated as compromised and replaced.',
    references: ['https://cwe.mitre.org/data/definitions/321.html'],
  },
  {
    id: 'generic_secret_assign',
    es: {
      label: 'Asignación sospechosa de un secreto',
      exploit:
        'Si esto es un secreto real, cualquiera que lea el bundle puede usarlo directamente.',
      why: 'Revísalo: si es real, muévelo a una variable de entorno del servidor y rótalo. Un valor que tiene que llegar al navegador (por ejemplo una clave publicable) está bien — confirma que este no sea uno secreto.',
    },
    label: 'Suspicious secret assignment',
    severity: 'medium',
    check: 1,
    cwe: 'CWE-798',
    regex:
      /\b(api[_-]?key|secret[_-]?key|secret|password|passwd|token|auth[_-]?token|private[_-]?key)\b\s*[:=]\s*["'`][A-Za-z0-9_\-./+=]{16,}["'`]/gi,
    validate: (match, text) => {
      if (
        /your[_-]?|example|placeholder|xxxx|<.*>|\.\.\.|changeme|dummy|test[_-]?key/i.test(match)
      ) {
        return null;
      }
      // `apikey: "<anon key>"` is how every Supabase client is configured, and that key is
      // public by design. Asking someone to review a value this can prove is fine is noise,
      // and on the stack this tool exists for it was noise twice per app.
      const literal = /["'`]([^"'`]+)["'`]\s*$/.exec(match)?.[1];
      if (literal && isPublicByDesign(literal, text)) return null;
      return { snippet: mask(match) };
    },
    exploit: 'If this is a live secret, anyone reading the bundle can use it directly.',
    why: 'Review it: if real, move it to a server-side environment variable and rotate it. A value that must reach the browser (e.g. a publishable key) is fine — confirm this is not a secret one.',
    references: [CWE_798],
  },
];

function evidenceOf(raw: string, extra: Record<string, string>): string {
  return extra.snippet ?? extra.key ?? (extra.role ? `JWT role=${extra.role}` : mask(raw));
}

const OWN_EXPLOIT = new Set([
  'generic_secret_assign',
  'firebase_web_api_key',
  'firebase_android_api_key',
  'firebase_ios_api_key',
]);

function buildFinding(
  pat: SecretPattern,
  raw: string,
  extra: Record<string, string>,
  source: string,
  where: 'bundle' | 'source' = 'bundle',
): Finding {
  const preamble = where === 'bundle' ? BUNDLE_EXPLOIT : SOURCE_EXPLOIT;
  const preambleEs = where === 'bundle' ? BUNDLE_EXPLOIT_ES : SOURCE_EXPLOIT_ES;
  return {
    id: pat.id,
    label: pat.label,
    severity: pat.severity,
    check: pat.check,
    cwe: pat.cwe,
    source,
    evidence: evidenceOf(raw, extra),
    // The "anyone can call the provider as you" preamble is right for a secret and wrong for
    // the two patterns that exist precisely because the value may be fine to ship.
    exploit: OWN_EXPLOIT.has(pat.id) ? pat.exploit : `${preamble} ${pat.exploit}`,
    why: pat.why,
    references: pat.references,
    es: {
      label: pat.es.label,
      exploit: OWN_EXPLOIT.has(pat.id) ? pat.es.exploit : `${preambleEs} ${pat.es.exploit}`,
      why: pat.es.why,
    },
  };
}

interface RawMatch {
  pat: SecretPattern;
  raw: string;
  index: number;
  extra: Record<string, string>;
}

/**
 * A static bearer token shipped to the browser.
 *
 * This needs its own pass because it cannot be found by matching a value. The token has no
 * vendor prefix and no recognisable shape — it is just hex — and after minification the
 * variable holding it is a single letter, so `generic_secret_assign` (which keys on names
 * like `api_key = "…"`) has nothing to grab either. Found in the wild as:
 *
 *     B="a852d372df4711967c81aa1c3b5629dfa12af8693eb67cd1"
 *     … fetch("/api/week", { headers: { Authorization: "Bearer ".concat(B) } })
 *
 * So the signal is the USE, not the value: a literal that ends up behind `Bearer`. A token
 * the client obtains — from a login, from storage, from an env var — is an identifier with no
 * literal assignment, and never matches.
 */
const BEARER_PATTERN: SecretPattern = {
  id: 'hardcoded_bearer',
  es: {
    label: 'Token bearer hardcodeado en el código del cliente',
    exploit:
      'El token está en un archivo que el sitio sirve a todo el mundo, así que todos los visitantes tienen la misma credencial. Cualquiera que abra la pestaña de red puede reutilizarlo contra las rutas de API que autoriza.',
    why: 'Un token bearer compilado en el bundle es un secreto compartido que se le entrega a cada visitante, y no se puede revocar para uno sin revocarlo para todos. Que dé acceso a algo depende de lo que haga el servidor con él — pero un token estático en código de cliente no es autenticación, y si es la única comprobación, la API es pública de hecho.',
  },
  label: 'Hardcoded bearer token in client code',
  severity: 'high',
  check: 1,
  cwe: 'CWE-798',
  // Never executed: this pass finds its own matches. Present so the shape stays uniform.
  regex: /(?!)/g,
  exploit:
    'The token is in a file the site serves to everyone, so every visitor holds the same credential. Anyone who opens the network tab can replay it against the API routes it authorises.',
  why: 'A bearer token compiled into the bundle is a shared secret handed to every visitor, and it cannot be revoked for one person without revoking it for all. Whether that grants access to anything depends on what the server does with it — but a static token in client code is not authentication, and if it is the only check, the API is effectively public.',
  references: [CWE_798, 'https://cwe.mitre.org/data/definitions/798.html'],
};

/** Obvious documentation stand-ins, so a README example is never reported as a live key. */
const PLACEHOLDER =
  /^(?:your|my|example|sample|test|demo|dummy|fake|fixture|changeme|replace|insert|token|abc|xxx)|(?:here|placeholder|token|key)$|\.\.\.|<|\$\{/i;

/** A JWT: three base64url segments, the first one a `{"alg"…` header. */
const JWT_SHAPE = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** Enough variety to be a generated credential rather than a word or a repeated character. */
function looksGenerated(value: string): boolean {
  if (value.length < 20 || PLACEHOLDER.test(value) || typedByHand(value)) return false;
  if (new Set(value).size < 8) return false;
  if (!/\d/.test(value) || !/[A-Za-z]/.test(value)) return false;
  // A dotted value is only credential-shaped when it is a JWT. The charset here has to allow
  // dots for that case, and allowing them let a namespaced library string through: a real
  // scan reported `Authorization: Bearer i18next.…` off a translation bundle, at high
  // severity, on somebody's production site. A token is one opaque run or it is a JWT.
  if (value.includes('.') && !JWT_SHAPE.test(value)) return false;
  if (JWT_SHAPE.test(value) && !signedJwt(value)) return false;
  return true;
}

/**
 * Credentials that are supposed to be in the browser, and are supposed to travel as a bearer
 * token. Reporting one is not a small inaccuracy: it is the single most common shape in the
 * exact ecosystem this tool exists for, so it would fire on almost every Supabase app anyone
 * pointed it at — and a scanner that cries about the documented, correct design is a scanner
 * people stop reading. Found by scanning real Lovable apps: two of eight shipped an anon JWT
 * behind `Authorization: Bearer`, exactly as Supabase's own client does.
 *
 * `service_role` is deliberately not here. That one bypasses RLS and is a critical finding of
 * its own, caught by `supabase_service_role` — unless it is the CLI's demo key and `text`, the
 * file it was found in, sends it only to a local stack or a hosted project (see
 * `demoKeyGoesNowhere`). PostHog's project key (`phc_`) only sends events and is meant for the
 * browser; its personal keys (`phx_`) are not here.
 */
export function isPublicByDesign(value: string, text?: string): boolean {
  if (/^(?:sb_publishable_|phc_)/.test(value)) return true;
  const demo = text !== undefined && JWT_SHAPE.test(value) && isSupabaseDemoKey(value);
  if (demo && demoKeyGoesNowhere(text)) return true;
  const role = decodeJwtRole(value);
  return role === 'anon' || role === 'authenticated';
}

function* matchBearerTokens(text: string): Generator<RawMatch> {
  const found = new Map<string, number>();

  // 1. The literal sitting inside the header string itself.
  const inline = /["'`]\s*Bearer\s+([A-Za-z0-9._~+/=-]{20,})\s*["'`]/g;
  let m: RegExpExecArray | null;
  while ((m = inline.exec(text)) !== null) {
    const value = m[1]!;
    if (looksGenerated(value) && !isPublicByDesign(value, text) && !found.has(value)) {
      found.set(value, m.index);
    }
  }

  // 2. Minified: `"Bearer ".concat(B)`, `` `Bearer ${B}` `` or `"Bearer "+B`, with the literal
  //    assigned to B somewhere else in the file.
  const indirect = /["'`]Bearer\s*["'`]?\s*(?:\.concat\(|\+\s*|\$\{)\s*([A-Za-z_$][\w$]*)/g;
  while ((m = indirect.exec(text)) !== null) {
    const ident = m[1]!;
    const assign = new RegExp(`\\b${ident}\\s*[=:]\\s*["'\`]([A-Za-z0-9._~+/=-]{20,})["'\`]`, 'g');
    let a: RegExpExecArray | null;

    // Every candidate first, then a decision — never "report each one as it turns up".
    // A minified file reuses `B` for a dozen unrelated things, so taking each assignment on
    // sight reported whatever string happened to share the name: a real scan produced
    // `Authorization: Bearer i18n…` from a translation bundle. When more than one distinct
    // credential-shaped literal answers to the identifier, which one reaches the header is
    // unknowable from a regex, and the tie goes to saying nothing.
    const candidates = new Map<string, number>();
    while ((a = assign.exec(text)) !== null) {
      const value = a[1]!;
      if (looksGenerated(value) && !isPublicByDesign(value, text)) candidates.set(value, a.index);
    }
    if (candidates.size !== 1) continue;

    const [value, index] = [...candidates][0]!;
    if (!found.has(value)) found.set(value, index);
  }

  for (const [value, index] of found) {
    yield {
      pat: BEARER_PATTERN,
      raw: value,
      index,
      extra: { key: mask(value), snippet: `Authorization: Bearer ${mask(value)}` },
    };
  }
}

/**
 * A Google API key that is a Firebase web app's `apiKey`.
 *
 * That key is public by design: the Firebase SDK needs it in the browser, it opens no data on
 * its own — Security Rules do that — and a rotated key is just as visible as the old one. So
 * "a Google key leaked, rotate it" is the wrong sentence twice over. The real question is what
 * else the key can call: unrestricted, it works against every Google API enabled in the
 * project, including paid ones. The finding asks for that, at the severity that matches.
 */
type FirebasePlatform = 'web' | 'android' | 'ios';

const FIREBASE_TEXT: Record<
  FirebasePlatform,
  { label: string; labelEs: string; where: string; whereEs: string; how: string; howEs: string }
> = {
  web: {
    label: 'Firebase web API key',
    labelEs: 'Clave web de Firebase',
    where: 'This key is meant to be in the browser: the Firebase SDK needs it',
    whereEs: 'Esta clave está hecha para ir en el navegador: el SDK de Firebase la necesita',
    how: 'restrict it to your sites (HTTP referrers)',
    howEs: 'restríngela a tus sitios (referentes HTTP)',
  },
  android: {
    label: 'Firebase API key for Android',
    labelEs: 'Clave de Firebase para Android',
    where:
      'This key ships inside the app: the Firebase SDK reads it from google-services.json and anyone can pull it out of the APK',
    whereEs:
      'Esta clave va dentro de la app: el SDK de Firebase la lee de google-services.json y cualquiera puede sacarla del APK',
    how: 'restrict it to Android apps — your package name and the SHA-1 of the signing certificate (the Play App Signing one too, if you use it)',
    howEs:
      'restríngela a apps Android: tu nombre de paquete y la huella SHA-1 del certificado de firma (también la de Play App Signing, si la usas)',
  },
  ios: {
    label: 'Firebase API key for iOS',
    labelEs: 'Clave de Firebase para iOS',
    where:
      'This key ships inside the app: the Firebase SDK reads it from GoogleService-Info.plist and anyone can pull it out of the IPA',
    whereEs:
      'Esta clave va dentro de la app: el SDK de Firebase la lee de GoogleService-Info.plist y cualquiera puede sacarla del IPA',
    how: 'restrict it to iOS apps — your bundle ID',
    howEs: 'restríngela a apps iOS: tu bundle ID',
  },
};

/**
 * A Google API key that is a Firebase app's `apiKey`, on the web, Android or iOS.
 *
 * That key is public by design: the Firebase SDK needs it where the app runs, it opens no data
 * on its own — Security Rules do that — and a rotated key is just as visible as the old one. So
 * "a Google key leaked, rotate it" is the wrong sentence twice over. The real question is what
 * else the key can call: unrestricted, it works against every Google API enabled in the
 * project, including paid ones. Each platform gets its own name and only its own restriction —
 * telling someone their Android key "is meant to be in the browser" is how a report loses them.
 */
function firebaseKeyPattern(platform: FirebasePlatform): SecretPattern {
  const t = FIREBASE_TEXT[platform];
  return {
    id: `firebase_${platform}_api_key`,
    es: {
      label: `${t.labelEs} — confirma que esté restringida`,
      exploit: `${t.whereEs}, y por sí sola no abre tus datos (eso lo deciden tus reglas de seguridad). El riesgo es qué más puede llamar: sin restricciones, cualquiera puede usarla contra cualquier API de Google activada en el proyecto, incluidas las de pago como Gemini o Maps, a tu costa.`,
      why: `No la rotes: una clave nueva quedaría igual de visible. En Google Cloud Console → APIs y servicios → Credenciales, ${t.howEs}, y limítala a las APIs que usa la app: Identity Toolkit y Token Service para el inicio de sesión, y Firebase Installations y FCM Registration si usa notificaciones. Después prueba que el inicio de sesión y las notificaciones sigan funcionando.`,
    },
    label: `${t.label} — confirm it is restricted`,
    severity: 'low',
    check: 2,
    cwe: 'CWE-284',
    regex: /(?!)/g,
    exploit: `${t.where}, and on its own it opens none of your data — your Security Rules decide that. The risk is what else it can call: unrestricted, anyone can use it against any Google API enabled in the project, including paid ones like Gemini or Maps, on your bill.`,
    why: `Do not rotate it: a new key would be just as visible. In Google Cloud Console → APIs & Services → Credentials, ${t.how}, and limit it to the APIs the app uses: Identity Toolkit and Token Service for sign-in, plus Firebase Installations and FCM Registration if it sends notifications. Then check that sign-in and notifications still work.`,
    references: [
      'https://firebase.google.com/docs/projects/api-keys',
      'https://cloud.google.com/docs/authentication/api-keys#adding-api-restrictions',
    ],
  };
}

const FIREBASE_KEYS: Record<FirebasePlatform, SecretPattern> = {
  web: firebaseKeyPattern('web'),
  android: firebaseKeyPattern('android'),
  ios: firebaseKeyPattern('ios'),
};

/** What sits next to a Firebase web config, minified or not, in code or in a `.env`. */
const FIREBASE_CONTEXT =
  /firebaseapp\.com|messagingSenderId|MESSAGING_SENDER_ID|\bappId\b\s*:\s*["'`]1:\d+:web:|mobilesdk_app_id|"project_number"|GOOGLE_APP_ID|GCM_SENDER_ID|firebasestorage\.app/;

/** How far around a key to look for its Firebase config. A config object is a few hundred bytes. */
const FIREBASE_WINDOW = 600;

/** Which Firebase app a Google key belongs to, from the config around it; null when none. */
function firebasePlatform(text: string, index: number, length: number): FirebasePlatform | null {
  // The two mobile config files are recognised whole: in a google-services.json with OAuth
  // clients the key can sit 700 characters from its app id, past any window worth using.
  if (/"project_info"\s*:/.test(text) && /"client_info"\s*:/.test(text)) return 'android';
  if (/<key>GOOGLE_APP_ID<\/key>/.test(text)) return 'ios';
  const around = text.slice(Math.max(0, index - FIREBASE_WINDOW), index + length + FIREBASE_WINDOW);
  if (!FIREBASE_CONTEXT.test(around)) return null;
  // A file that holds every platform's options (Flutter's firebase_options.dart) puts each key
  // right before its own `appId: '1:…:android:…'`. The first app id after the key names it; the
  // window alone would see the neighbouring platform too.
  const next = /\b1:\d+:(android|ios|web):/.exec(text.slice(index, index + length + 300))?.[1];
  if (next === 'android' || next === 'ios' || next === 'web') return next;
  if (/mobilesdk_app_id|:android:|"client_info"/.test(around)) return 'android';
  if (/GOOGLE_APP_ID|BUNDLE_ID|:ios:/.test(around)) return 'ios';
  return 'web';
}

/** The literal a `generic_secret_assign` match assigns, quotes stripped. */
function assignedLiteral(raw: string): string | null {
  return /["'`]([^"'`]+)["'`]\s*$/.exec(raw)?.[1] ?? null;
}

/** Rules whose match is not a key: a sentence, a URL, a PEM block, a JWT's JSON. */
const HAND_CHECK_EXEMPT = new Set([
  'generic_secret_assign',
  'db_connection_string',
  'private_key_block',
  'supabase_service_role',
]);

function* matchSecrets(text: string): Generator<RawMatch> {
  // Every value a specific rule already named. The generic `api_key = "…"` rule exists for
  // secrets nothing else recognises; firing it again on a key a vendor rule just reported is
  // the same key counted twice, in two severities, with two different pieces of advice.
  const named: string[] = [];
  for (const match of matchBearerTokens(text)) {
    named.push(match.raw);
    yield match;
  }
  const seen = new Set<string>();
  for (const pat of SECRET_PATTERNS) {
    pat.regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pat.regex.exec(text)) !== null) {
      const raw = m[0];
      let extra: Record<string, string> = {};
      if (!HAND_CHECK_EXEMPT.has(pat.id) && typedByHand(raw)) continue;
      if (pat.validate) {
        const v = pat.validate(raw, text);
        if (!v) continue;
        extra = v;
      }
      if (pat.id === 'generic_secret_assign') {
        const literal = assignedLiteral(raw);
        if (literal && named.some((v) => literal.includes(v) || v.includes(literal))) continue;
      }
      const platform =
        pat.id === 'google_api_key' ? firebasePlatform(text, m.index, raw.length) : null;
      const found = platform ? FIREBASE_KEYS[platform] : pat;
      const key = `${found.id}:${raw}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (pat.id !== 'generic_secret_assign') named.push(raw);
      yield { pat: found, raw, index: m.index, extra };
    }
  }
}

/** Every id a secret finding can carry, for the pass that folds one key found in many files. */
export const SECRET_IDS = new Set<string>([
  ...SECRET_PATTERNS.map((p) => p.id),
  ...Object.values(FIREBASE_KEYS).map((p) => p.id),
  'google_browser_api_key',
  'hardcoded_bearer',
]);

/**
 * One finding per key, wherever it appears.
 *
 * A key the build inlines lands in every chunk that imports it — the page bundle, the service
 * worker, the shared vendor chunk — and each file used to be its own finding. Four "exposed
 * key" lines for one key read as four leaks. The first place it was found stays the `source`;
 * the rest are named in the evidence, so nobody has to wonder whether a file was missed.
 */
export function mergeRepeatedSecrets(findings: Finding[]): Finding[] {
  const first = new Map<string, { finding: Finding; others: string[] }>();
  const out: Finding[] = [];
  for (const f of findings) {
    if (!SECRET_IDS.has(f.id) || !f.evidence) {
      out.push(f);
      continue;
    }
    const key = `${f.id}\u0000${f.evidence}`;
    const prior = first.get(key);
    if (!prior) {
      const copy = { ...f };
      first.set(key, { finding: copy, others: [] });
      out.push(copy);
      continue;
    }
    if (f.source && f.source !== prior.finding.source && !prior.others.includes(f.source)) {
      prior.others.push(f.source);
    }
  }
  for (const { finding, others } of first.values()) {
    if (others.length === 0) continue;
    const shown = others.slice(0, 3).map((s) => s.replace(/^https?:\/\/[^/]+/, ''));
    const more = others.length > 3 ? ` +${others.length - 3}` : '';
    const base = finding.evidence ?? '';
    finding.evidence = `${base} — also in ${shown.join(', ')}${more}`;
    if (finding.es) {
      finding.es = { ...finding.es, evidence: `${base} — también en ${shown.join(', ')}${more}` };
    }
    // One web key served by several apps needs every one of their domains in its referrer
    // restriction; the one left out stops signing in the moment the restriction is saved.
    if (finding.id === 'firebase_web_api_key') {
      finding.why = `${finding.why} It appears in ${others.length + 1} places: put the domain of every app that serves it in the referrer restriction, or sign-in breaks in the one you leave out.`;
      if (finding.es?.why) {
        finding.es.why = `${finding.es.why} Aparece en ${others.length + 1} lugares: pon en la restricción por referente el dominio de cada app que la sirve, o el inicio de sesión dejará de funcionar en la que olvides.`;
      }
    }
  }
  return out;
}

/**
 * Secrets across a set of crawled pages, deduped against what an earlier pass already found.
 *
 * Exists because the URL scanner used to run the secret scanner on the home page and the
 * external bundles only — a crawled secondary page was mined for meta tags and nothing else.
 * On a site whose marketing lives on `/` and whose actual application lives on `app.html`,
 * that meant the code was never scanned. Dedup is by id+evidence, so the same key appearing
 * on several pages is reported once rather than once per page.
 */
export function scanCrawledPages(
  pages: { url: string; html: string }[],
  skipUrls: Iterable<string>,
  alreadyFound: Finding[],
): Finding[] {
  const skip = new Set(skipUrls);
  const seen = new Set(alreadyFound.map((f) => `${f.id}:${f.evidence ?? ''}`));
  const out: Finding[] = [];
  for (const page of pages) {
    if (skip.has(page.url)) continue;
    for (const f of scanText(page.html, page.url)) {
      const key = `${f.id}:${f.evidence ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(f);
    }
  }
  return out;
}

/** Scans a fetched bundle; source is the bundle URL. */
export function scanText(text: string, sourceUrl: string): Finding[] {
  const out: Finding[] = [];
  for (const { pat, raw, extra } of matchSecrets(text)) {
    out.push(buildFinding(pat, raw, extra, sourceUrl));
  }
  return out;
}

/** Scans a local source file; source is `relPath:line` for exact context. */
export function scanSource(text: string, relPath: string): Finding[] {
  const out: Finding[] = [];
  for (const { pat, raw, index, extra } of matchSecrets(text)) {
    const line = text.slice(0, index).split('\n').length;
    out.push(buildFinding(pat, raw, extra, `${relPath}:${line}`, 'source'));
  }
  return out;
}

/**
 * Scans data returned by an open API (e.g. a readable table row) for live third-party
 * secrets users pasted into content — the Moltbook pattern (OpenAI keys inside DMs).
 * The framing differs from a bundle leak: the secret is in world-readable data.
 */
export function scanReturnedData(text: string, source: string): Finding[] {
  const out: Finding[] = [];
  for (const { pat, raw, extra } of matchSecrets(text)) {
    if (pat.id === 'generic_secret_assign') continue; // too noisy against arbitrary row JSON
    out.push({
      id: `data_${pat.id}`,
      label: `${pat.label.replace(/ in the client$/, '')} exposed in readable data`,
      severity: pat.severity,
      check: pat.check,
      cwe: pat.cwe,
      source,
      evidence: evidenceOf(raw, extra),
      exploit: `A live secret sits in a database row readable without authentication. ${pat.exploit}`,
      why: 'World-readable user content contains a real third-party secret, so the breach extends to that provider. Redact secrets server-side and rotate the exposed one.',
      references: pat.references,
      es: {
        label: `${pat.es.label.replace(/ en el cliente$/, '')} expuesto en datos legibles`,
        exploit: `Hay un secreto real en una fila de base de datos legible sin autenticación. ${pat.es.exploit}`,
        why: 'Contenido de usuario legible por todo el mundo contiene un secreto real de un tercero, así que la brecha se extiende a ese proveedor. Redacta los secretos en el servidor y rota el que quedó expuesto.',
      },
    });
  }
  return out;
}

/** Extracts the public Supabase project URL and a probe key (anon JWT / publishable / secret). */
export function extractSupabaseConfig(text: string): SupabaseConfig | null {
  const urlMatch = text.match(/https:\/\/([a-z0-9]{20})\.supabase\.co/);
  if (!urlMatch) return null;
  const projectUrl = `https://${urlMatch[1]}.supabase.co`;

  // Prefer an anon JWT; fall back to the new-format publishable key; then secret.
  const jwtRe = new RegExp(JWT_RE.source, 'g');
  let jm: RegExpExecArray | null;
  while ((jm = jwtRe.exec(text)) !== null) {
    if (decodeJwtRole(jm[0]) === 'anon') {
      return { projectUrl, anonKey: jm[0], keyKind: 'anon-jwt' };
    }
  }
  const pub = text.match(SB_PUBLISHABLE_RE);
  if (pub) return { projectUrl, anonKey: pub[0], keyKind: 'publishable' };
  const sec = text.match(SB_SECRET_RE);
  if (sec) return { projectUrl, anonKey: sec[0], keyKind: 'secret' };
  return { projectUrl, anonKey: null };
}

/**
 * Env name prefixes a bundler copies into the JavaScript the browser downloads. A key under one
 * of them is public in production however carefully the `.env` itself is ignored.
 */
export const BROWSER_ENV_PREFIXES = [
  'NEXT_PUBLIC_',
  'VITE_',
  'PUBLIC_',
  'REACT_APP_',
  'EXPO_PUBLIC_',
  'GATSBY_',
  'NUXT_PUBLIC_',
  'VUE_APP_',
];

/** A `.env` line whose name starts with one of BROWSER_ENV_PREFIXES. */
export const BROWSER_ENV_PREFIX = new RegExp(
  `^\\s*(?:export\\s+)?(?:${BROWSER_ENV_PREFIXES.join('|')})`,
);

/** The line a finding sits on, read back from its `path:line` source; empty when it has none. */
export function sourceLine(text: string, source: string | undefined): string {
  const n = Number(source?.match(/:(\d+)$/)?.[1]);
  return Number.isFinite(n) ? (text.split('\n')[n - 1] ?? '') : '';
}

/**
 * A key in an ignored `.env` under a browser prefix (`VITE_…`). It was going to be called
 * "local, not leaked" — and it ships in every build. A Google key there is the Maps or Places
 * key a page needs, public by design and only safe restricted; anything else is a secret that
 * reached the browser, at its own rule's severity.
 */
export function asBrowserBound(f: Finding): Finding {
  if (f.id === 'google_api_key') {
    return {
      ...f,
      id: 'google_browser_api_key',
      severity: 'low',
      label: 'Google API key for the browser — confirm it is restricted',
      exploit:
        'The variable has a browser prefix, so the bundler puts the key in the JavaScript every visitor downloads. That is how a Maps or Places key works — and unrestricted, anyone can use it against any Google API enabled in the project, paid ones included.',
      why: 'In Google Cloud Console → Credentials, restrict it to your sites (HTTP referrers) and to the APIs the page uses (Maps JavaScript, Places…). Rotating it changes nothing: the new one ships the same way.',
      es: {
        ...f.es,
        label: 'Clave de Google para el navegador — confirma que esté restringida',
        exploit:
          'La variable tiene un prefijo de navegador, así que el bundler pone la clave en el JavaScript que descarga cada visitante. Así funciona una clave de Maps o Places, y sin restricciones cualquiera puede usarla contra cualquier API de Google activada en el proyecto, incluidas las de pago.',
        why: 'En Google Cloud Console → Credenciales, restríngela a tus sitios (referentes HTTP) y a las APIs que usa la página (Maps JavaScript, Places…). Rotarla no cambia nada: la nueva viaja igual.',
      },
    };
  }
  return {
    ...f,
    label: `${f.label} — under a browser prefix, it ships in the build`,
    exploit:
      `The variable has a browser prefix, so the bundler copies the value into the JavaScript every visitor downloads, even though the .env file is ignored. ${f.exploit ?? ''}`.trim(),
    es: {
      ...f.es,
      label: `${f.es?.label ?? f.label} — con prefijo de navegador, viaja en el build`,
      exploit:
        `La variable tiene un prefijo de navegador, así que el bundler copia el valor en el JavaScript que descarga cada visitante, aunque el .env esté ignorado. ${f.es?.exploit ?? ''}`.trim(),
    },
  };
}

/**
 * A key in a file git ignores and has never committed: on this machine, not in the repository.
 *
 * It is still a live key, and worth deleting if nothing uses it — but calling it critical next
 * to a key that really is public put the two on the same line, and the one that mattered got
 * read with the same shrug as the one that did not.
 */
export function asLocalOnly(f: Finding): Finding {
  return {
    ...f,
    severity: 'low',
    label: `${f.label} — in a file git ignores`,
    exploit:
      'This file is ignored by git and was never committed, so the key has not leaked. It may still work, on this machine and in its backups.',
    why: 'If the app no longer uses it, delete it from the file and revoke it at the provider. If it does, keep it here — this is where it belongs.',
    es: {
      ...f.es,
      label: `${f.es?.label ?? f.label} — en un archivo que git ignora`,
      exploit:
        'Este archivo está fuera de git y nunca se subió, así que la clave no se filtró. Puede seguir funcionando, en esta máquina y en sus copias de seguridad.',
      why: 'Si la app ya no la usa, bórrala del archivo y anúlala en el proveedor. Si la usa, déjala aquí: es su lugar.',
    },
  };
}
