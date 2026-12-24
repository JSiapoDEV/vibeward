// Whether a file of environment variables holds anything real — judged by what is in it, not
// by what it is called.
//
// The name was the whole test before: `.env.example`, `.env.sample` and `.env.template` were
// trusted as samples and never even read, and anything else starting with `.env` was a "high"
// for being in git. Both halves were wrong in practice. `.env.staging.example` is a sample by
// any reading and was reported high, while a real password in a file called `.env.example`
// was never looked at, and `production.env` was not recognised as an env file at all. People
// name these files however they like; what is written in them is the part that leaks.

import { RESERVED_HOST, isPublicByDesign } from './secrets.js';

/** `.env`, `.env.<anything>` and `<anything>.env`. */
export function isEnvFile(base: string): boolean {
  return base.startsWith('.env') || base.endsWith('.env');
}

/** A sample by its name: committed on purpose, so it is reported only for a real value in it. */
export const ENV_TEMPLATE = /\.(?:example|sample|template|dist|tpl)$/i;

/** A word in a variable's name that says its value is a secret. */
const SECRET_WORD = new Set([
  'KEY',
  'APIKEY',
  'TOKEN',
  'SECRET',
  'PASSWORD',
  'PASSWD',
  'PASS',
  'PWD',
  'PRIVATE',
  'CREDENTIAL',
  'CREDENTIALS',
  'SALT',
  'DSN',
]);

/**
 * A last word that says the value is about a secret without being one: where a key file lives,
 * what a password field is called, how long a token lasts.
 */
const NOT_THE_SECRET = new Set([
  'PATH',
  'FILE',
  'DIR',
  'NAME',
  'ID',
  'URL',
  'URI',
  'HOST',
  'PORT',
  'USER',
  'USERNAME',
  'EMAIL',
  'LENGTH',
  'EXPIRES',
  'EXPIRY',
  'TTL',
  'ALGORITHM',
  'HEADER',
  'FIELD',
  'PROVIDER',
  'REGION',
  // How a token behaves, not what it is: `TOKEN_EXPIRES_IN=15m`, `TOKEN_MODE=query`.
  'IN',
  'MODE',
  'TYPE',
]);

/** What a sample writes instead of a value, in English and Spanish. */
const PLACEHOLDER =
  /your|\btu[_-]|change|replace|example|ejemplo|placeholder|xxx|\*{3,}|<[^>]*>|\.\.\.|dummy|todo|aqu[ií]|sample|fake|^\$\{[^}]*\}$|^\$[A-Z_][A-Z0-9_]*$/i;

/** A value that cannot be a secret whatever the variable is called: a flag, a number, a duration. */
const NOT_SECRET_VALUE = /^(?:true|false|null|none|yes|no|on|off|\d+(?:\.\d+)?|\d+\s*[smhdwy])$/i;

/** A machine-local host: a credential for it is a local convenience, not a leak. */
const LOCAL_HOST = /^(?:localhost|127(?:\.\d+){3}|0\.0\.0\.0|::1|\[::1\]|host\.docker\.internal)$/i;

/**
 * Generated rather than written: letters mixed with digits or symbols, or a long run of mixed
 * case. A sample is full of words standing in for values — `api-key`, `random-long-secret`,
 * `dev-secret-change-me`, `root` — and a real credential is almost never only that.
 */
function looksGenerated(value: string): boolean {
  if (value.length < 8 || !/[A-Za-z]/.test(value)) return false;
  if (/\d/.test(value) || /[^A-Za-z0-9_-]/.test(value)) return true;
  return (
    value.length >= 20 && /[a-z]/.test(value) && /[A-Z]/.test(value) && new Set(value).size >= 12
  );
}

/** `user:password@host` in a connection string, or null when it carries no password. */
function urlCredential(value: string): { password: string; host: string } | null {
  const m = /^[a-z][a-z0-9+.-]*:\/\/[^:/@\s]+:([^@\s]+)@(\[[^\]]+\]|[^:/?\s]+)/i.exec(value);
  return m ? { password: m[1]!, host: m[2]! } : null;
}

function isPlaceholder(value: string): boolean {
  return value === '' || PLACEHOLDER.test(value);
}

function unquote(raw: string): string {
  const v = raw.trim();
  const quoted = /^(["'`])([\s\S]*)\1$/.exec(v);
  if (quoted) return quoted[2]!;
  // An unquoted value ends where a comment starts.
  return v.replace(/\s+#.*$/, '').trim();
}

/**
 * The names of the variables whose values look real. Never the values: this list goes into a
 * report, and a report is not where a secret should be copied to.
 *
 * `sample` is for a file named as one (`.env.example`…). There a value has to look generated
 * to count, because words standing in for values are what a sample is made of. In any other
 * env file, every value that is not an obvious placeholder counts: a committed `.env` with
 * `DB_PASSWORD=summer` is a password in git, however weak.
 */
export function realEnvValues(content: string, { sample = false } = {}): string[] {
  const names: string[] = [];
  for (const line of content.replace(/\r\n?/g, '\n').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!m) continue;
    const name = m[1]!;
    const value = unquote(m[2]!);

    // A credential inside a connection string counts whatever the variable is called — unless
    // the database is on this machine, which is what vibeward already says of connection strings.
    const inUrl = urlCredential(value);
    if (inUrl !== null) {
      const local = LOCAL_HOST.test(inUrl.host) || RESERVED_HOST.test(inUrl.host);
      const real = !isPlaceholder(inUrl.password) && (!sample || looksGenerated(inUrl.password));
      if (real && !local) names.push(name);
      continue;
    }

    const words = name.toUpperCase().split('_').filter(Boolean);
    if (!words.some((w) => SECRET_WORD.has(w))) continue;
    if (NOT_THE_SECRET.has(words[words.length - 1]!)) continue;
    // A public key is public by definition: `VAPID_PUBLIC_KEY`, `STRIPE_PUBLISHABLE_KEY`. Only
    // when it is the key that is called public — `NEXT_PUBLIC_STRIPE_SECRET_KEY` is a secret
    // that ships to the browser, and the framework prefix does not make it any less of one.
    if (/(?:^|_)(?:PUBLIC|PUBLISHABLE)_KEY$/i.test(name)) continue;
    if (isPlaceholder(value) || NOT_SECRET_VALUE.test(value)) continue;
    // A path to a key file is not the key.
    if (/^(?:\.{0,2}\/|~\/|[A-Za-z]:\\)/.test(value)) continue;
    // Supabase's anon key and publishable keys are meant to be public.
    if (isPublicByDesign(value, content)) continue;
    if (sample && !looksGenerated(value)) continue;
    names.push(name);
  }
  return names;
}
