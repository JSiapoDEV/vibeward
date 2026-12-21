// What a folder scan notices in code without judging it: where HTML is written from data, which
// files take requests, which tools an MCP server exposes, and which AI builder made the project.
// It decides nothing. The pending items in reporters/pending.ts turn it into questions for whoever
// reads the report.

/** The AI app builders whose own security scan a pending item can point at. */
export type Builder = 'lovable' | 'bolt' | 'v0' | 'replit';

/** Signals gathered file by file during a folder scan. */
export interface ReviewSignals {
  builder: Builder | null;
  /** Files that write HTML from a value: `dangerouslySetInnerHTML`, `v-html`, `innerHTML =`… */
  htmlSinks: Set<string>;
  /** Server code that answers a request: route handlers, server actions, Edge Functions. */
  serverEntry: Set<string>;
  /** Server code that fetches a URL built from something other than a literal. */
  dynamicFetch: Set<string>;
  /** The server entry points that take an id from the request — where ownership matters. */
  serverWithIds: Map<string, number>;
}

export function emptySignals(): ReviewSignals {
  return {
    builder: null,
    htmlSinks: new Set(),
    serverEntry: new Set(),
    dynamicFetch: new Set(),
    serverWithIds: new Map(),
  };
}

/** Tests, fixtures and stories, where a sink or a fetch is the point of the file. */
const NOT_APP_CODE =
  /(^|[\\/])(test|tests|__tests__|__mocks__|spec|fixtures?|e2e|cypress|playwright|stories)[\\/]|\.(test|spec|stories)\.[jt]sx?$|(^|[\\/])\.(?:claude|github|vscode|cursor|codex|agents|windsurf|opencode|gemini|idea)[\\/]/i;

const HTML_SINK =
  /dangerouslySetInnerHTML|\bv-html\s*=|\{@html\s|\bset:html\s*=|\.(?:innerHTML|outerHTML)\s*=(?!=)|\binsertAdjacentHTML\s*\(|\bdocument\.write\s*\(/;

/**
 * Paths whose file IS a request handler by convention: an Edge Function, a Next.js route
 * handler, a pages-router API route. A folder merely named `api/` or `server/` is not one of
 * these — a whole backend lives there, config and crons included, and listing all of it
 * turned a precise question into a directory listing.
 */
const SERVER_PATH =
  /(^|[\\/])supabase[\\/]functions[\\/][^\\/]+[\\/]index\.[jt]s$|(^|[\\/])app[\\/](?:.+[\\/])?route\.[jt]s$|(^|[\\/])pages[\\/]api[\\/].+\.[jt]s$/i;

/** A file that registers routes itself: Express, Fastify, Hono, Koa routers and the like. */
// `api.get('/x')` is not here: that is how a browser-side client calls a route, and it put
// fourteen React hooks on a list of server entry points.
const ROUTE_REGISTRATION =
  /\b(?:app|router|server|fastify|routes?|hono)\.(?:get|post|put|patch|delete|all)\s*\(\s*['"`]\/|\.route\s*\(\s*\{[^}]*\burl\s*:|\bcreateRoute\s*\(/;

/** Code that runs in the browser by declaration. */
const USE_CLIENT = /^\s*['"]use client['"]/m;

/** Tools an MCP server exposes: each one is an entry point that takes its arguments from a model. */
// By what the file defines, not by the folder it sits in: a folder named `tools/` listed every
// helper next to the one file that registers the tools.
// Also the tool definitions a chat model calls (OpenAI and Anthropic style): their arguments
// come from a model reading user text, which makes them entry points like any route.
const MCP_TOOL =
  /\.(?:tool|registerTool)\s*\(\s*['"`][\w.-]+['"`]|\b(?:input_schema|inputSchema)\s*:|\bname\s*:\s*['"`][\w-]+['"`][\s\S]{0,400}?\bparameters\s*:\s*\{\s*type\s*:\s*['"]object/;

/** A route that takes an identifier from the request: `/:id`, `[id]`, `req.params`. */
// A parameter that names a record: `:id`, `:cardId`, `req.params.userId`. `:ticker` or `:slug`
// point at public things, and counting them put a stock-quote route among the ownership checks.
const TAKES_ID =
  /['"`][^'"`\n]*\/:\w*(?:id|Id|ID)\b|\breq(?:uest)?\.params\.\w*(?:id|Id|ID)\b|\bc\.req\.param\s*\(\s*['"`]\w*(?:id|Id|ID)['"`]|\bparams\.\w*[iI]d\b/;

/** Code that escapes what it puts into HTML: the file has thought about it. */
// A file that defines its own escaper — whatever it calls it, `escapar` included — is known by
// what the escaper does: it turns `&` and `<` into entities.
const HTML_ESCAPE =
  /\bescapeHtml\s*\(|\bescapeHTML\s*\(|DOMPurify|sanitize-html|\bsanitizeHtml\s*\(|\bhe\.(?:encode|escape)\s*\(|from\s+['"]escape-html['"]|['"`]&amp;['"`][\s\S]{0,120}['"`]&lt;['"`]|['"`]&lt;['"`][\s\S]{0,120}['"`]&amp;['"`]/;

/**
 * Code with the contents of every template literal removed. A server file that builds an HTML
 * page often carries a `<script>` with a `fetch(` in it — code that runs in the browser, not on
 * the server — and reading it as server code produced an SSRF lead about a fixed URL.
 */
function outsideTemplates(content: string): string {
  return content.replace(/`(?:\\[\s\S]|[^`\\])*`/g, '``');
}

/** A server action module, wherever it lives. */
const USE_SERVER = /^\s*['"]use server['"]/m;

/** Code that reads what the caller sent. */
const REQUEST_INPUT =
  /\breq(?:uest)?\.(?:json|text|formData)\s*\(|\breq\.(?:body|query|params)\b|\bsearchParams\b|\bgetQuery\s*\(|\bformData\.get\s*\(/;

/** `fetch(` whose first argument does not start with a fixed `https://…` string. */
const DYNAMIC_FETCH = /\b(?:fetch|axios(?:\.(?:get|post))?|got)\s*\(\s*(?!['"`]https?:\/\/)/;

/**
 * True when every React HTML sink in the file inserts a fixed string: a literal, or a constant
 * defined in the same file as one, with no `${…}` inside. That is the theme-before-paint script
 * every Next.js app with dark mode carries, and nothing a visitor types can reach it. Any sink
 * this cannot prove fixed — an expression, a prop, a DOM assignment — keeps the file listed.
 */
function onlyFixedHtml(content: string): boolean {
  if (
    /\bv-html\s*=|\{@html\s|\bset:html\s*=|\.(?:innerHTML|outerHTML)\s*=(?!=)|\binsertAdjacentHTML\s*\(|\bdocument\.write\s*\(/.test(
      content,
    )
  ) {
    return false;
  }
  const values = [
    ...content.matchAll(/dangerouslySetInnerHTML\s*=\s*\{\{\s*__html\s*:\s*([^}]+?)\s*\}\}/g),
  ].map((m) => m[1]!.trim());
  if (values.length === 0) return false;
  const fixed = (v: string): boolean => {
    if (/^(['"])(?:(?!\1)[^\\]|\\.)*\1$/.test(v)) return true;
    if (/^`[^`]*`$/.test(v)) return !v.includes('${');
    // A builder called with nothing (`buildThemeScript()`) has no input a visitor could reach.
    if (/^[A-Za-z_$][\w$.]*\(\s*\)$/.test(v)) return true;
    if (/^[A-Za-z_$][\w$]*$/.test(v)) {
      const def = new RegExp(
        `\\b(?:const|let|var)\\s+${v.replace(/\$/g, '\\$')}\\s*=\\s*(\`[^\`]*\`|'[^'\\n]*'|"[^"\\n]*")`,
      ).exec(content);
      return Boolean(def && !def[1]!.includes('${'));
    }
    return false;
  };
  return values.every(fixed);
}

/** Which builder made this repository, from the files each one leaves behind. */
export function builderFromFile(relPath: string, content: string | null): Builder | null {
  const p = relPath.replace(/\\/g, '/');
  if (p === '.replit' || p === 'replit.nix') return 'replit';
  if (p.startsWith('.bolt/')) return 'bolt';
  if (p === 'package.json' && content) {
    if (/"lovable-tagger"\s*:/.test(content)) return 'lovable';
    // The name v0 gives every project it exports. A renamed project is not recognised, which
    // costs one pending item; a guess on anything vaguer would send a Bolt user to v0.
    if (/"name"\s*:\s*"my-v0-project"/.test(content)) return 'v0';
  }
  return null;
}

/** Records what one source file says about the review items. */
export function collectSignals(
  signals: ReviewSignals,
  relPath: string,
  content: string,
): ReviewSignals {
  if (NOT_APP_CODE.test(relPath)) return signals;
  if (HTML_SINK.test(content) && !onlyFixedHtml(content) && !HTML_ESCAPE.test(content)) {
    signals.htmlSinks.add(relPath);
  }
  const server =
    !USE_CLIENT.test(content) &&
    (SERVER_PATH.test(relPath) ||
      USE_SERVER.test(content) ||
      ROUTE_REGISTRATION.test(content) ||
      MCP_TOOL.test(content));
  if (server) {
    signals.serverEntry.add(relPath);
    // How many places in the file take an id: the files with the most come first.
    const ids = [...content.matchAll(new RegExp(TAKES_ID.source, 'g'))].length;
    if (ids > 0 || /\[[^\]]*id\]/i.test(relPath))
      signals.serverWithIds.set(relPath, Math.max(ids, 1));
    const code = outsideTemplates(content);
    if (REQUEST_INPUT.test(code) && DYNAMIC_FETCH.test(code)) signals.dynamicFetch.add(relPath);
  }
  return signals;
}

/** Which builder hosts this URL. v0 deploys to vercel.app like everyone else, so it is never guessed. */
export function builderFromHost(host: string): Builder | null {
  const h = host.toLowerCase();
  if (h === 'lovable.app' || h.endsWith('.lovable.app')) return 'lovable';
  if (h === 'bolt.host' || h.endsWith('.bolt.host')) return 'bolt';
  if (h.endsWith('.replit.app') || h.endsWith('.repl.co')) return 'replit';
  return null;
}
