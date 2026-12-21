// robots.txt, read the way a crawler reads it: which AI crawlers it shuts out, through which
// group, and whether the rule was written by the owner or injected by a CDN.

/** The crawlers that decide whether a site can be quoted inside an AI answer. */
export const AI_BOTS = [
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'anthropic-ai',
  'Claude-Web',
  'PerplexityBot',
  'CCBot',
  'Google-Extended',
  'Applebot-Extended',
  'Bytespider',
  'meta-externalagent',
];

interface RobotsRule {
  allow: boolean;
  path: string;
}

interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
}

/**
 * Groups the file the way a crawler does: consecutive `User-agent` lines share the rules
 * that follow, and the first rule line closes the agent list of that group.
 */
function parseRobots(text: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let takingAgents = false;

  for (const raw of text.split(/\r?\n/)) {
    const line = (raw.split('#')[0] ?? '').trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1]!.toLowerCase();
    const value = m[2]!.trim();

    if (field === 'user-agent') {
      if (!current || !takingAgents) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      takingAgents = true;
    } else if (field === 'allow' || field === 'disallow') {
      if (current) current.rules.push({ allow: field === 'allow', path: value });
      takingAgents = false;
    } else if (field !== 'sitemap' && field !== 'host') {
      takingAgents = false; // crawl-delay & friends belong to the group but end its agent list
    }
  }
  return groups;
}

function blocksEverything(rules: RobotsRule[]): boolean {
  // `Disallow:` empty allows everything; `Disallow: /$` only hides the home page.
  const disallowsRoot = rules.some((r) => !r.allow && /^\/\**$/.test(r.path.trim()));
  if (!disallowsRoot) return false;
  // A narrower `Allow:` re-opens part of the site. Calling that "blocked" would tell an
  // owner they are invisible to ChatGPT when they are not — the worst mistake this file
  // can make, so the tie always goes to "not blocked".
  return !rules.some((r) => r.allow && r.path.trim().startsWith('/'));
}

/**
 * Blocks that a CDN injects into robots.txt on the way out, wrapped in its own markers.
 *
 * These matter because the remediation is a different action in a different place. Cloudflare
 * turned its managed AI-crawler block on for a very large number of zones, so the file the
 * owner opens in their repo either does not contain the rule or is not the copy being served,
 * and "delete the Disallow line" sends them looking for something that is not there.
 */
const MANAGED_ROBOTS: { vendor: string; begin: RegExp; end: RegExp; where: string }[] = [
  {
    vendor: 'Cloudflare',
    begin: /^#\s*BEGIN\s+Cloudflare\s+Managed\s+content/i,
    end: /^#\s*END\s+Cloudflare\s+Managed\s+content/i,
    where:
      "the Cloudflare dashboard for this zone, under AI Crawl Control / the managed robots.txt setting — not in the site's own `robots.txt`",
  },
];

/** A vendor-injected robots.txt block and the agents declared inside it. */
export interface ManagedRobots {
  vendor: string;
  /** Where the owner has to go to change it, in prose. */
  where: string;
  /** Lower-cased `User-agent` values declared between the markers. */
  agents: Set<string>;
}

/** The vendor block in a robots.txt, if the file carries one. */
function detectManagedRobots(text: string): ManagedRobots | null {
  for (const m of MANAGED_ROBOTS) {
    let inside = false;
    let found = false;
    const agents = new Set<string>();
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (m.begin.test(line)) {
        inside = true;
        found = true;
        continue;
      }
      if (m.end.test(line)) {
        inside = false;
        continue;
      }
      if (!inside) continue;
      const ua = /^user-agent\s*:\s*(.+)$/i.exec(line);
      if (ua) agents.add(ua[1]!.trim().toLowerCase());
    }
    if (found) return { vendor: m.vendor, where: m.where, agents };
  }
  return null;
}

export interface RobotsVerdict {
  /** The watched AI crawlers this file actually shuts out. */
  bots: string[];
  /** Whether the ban comes from the `User-agent: *` group — measured, never inferred. */
  viaWildcard: boolean;
  /** The `User-agent` values whose group carries the offending `Disallow`. */
  blockingAgents: string[];
  /**
   * The vendor block, when one exists and at least one blocking agent is declared inside it.
   * `covers: 'all'` means editing the repo's file changes nothing at all.
   */
  managed: { vendor: string; where: string; covers: 'all' | 'some' } | null;
}

/** The watched AI crawlers that this robots.txt actually shuts out. */
export function robotsBlocksAI(robotsTxt: string | null): string[] {
  return analyzeRobots(robotsTxt).bots;
}

/**
 * Who is blocked and, just as importantly, *where the block is written*. Deducing the
 * source from the count ("all twelve blocked, so it must be the wildcard") is wrong on the
 * most common shape there is: twelve per-bot groups plus a permissive `User-agent: *`. Get
 * that wrong and the report describes a line the file does not contain, while the suggested
 * fix rewrites rules the owner does want.
 */
export function analyzeRobots(robotsTxt: string | null): RobotsVerdict {
  const empty: RobotsVerdict = {
    bots: [],
    viaWildcard: false,
    blockingAgents: [],
    managed: null,
  };
  if (!robotsTxt) return empty;
  // A soft 404 (the SPA's index.html served for /robots.txt) is not a robots policy.
  if (/^\s*(<!doctype|<html)/i.test(robotsTxt)) return empty;

  const groups = parseRobots(robotsTxt);
  const wildcard = groups.filter((g) => g.agents.includes('*'));
  const wildcardBlocks = wildcard.length > 0 && blocksEverything(wildcard.flatMap((g) => g.rules));

  const bots: string[] = [];
  const named = new Set<string>();
  for (const bot of AI_BOTS) {
    const own = groups.filter((g) => g.agents.includes(bot.toLowerCase()));
    // A group naming the bot wins outright: it is never merged with the `*` group.
    if (own.length > 0) {
      if (blocksEverything(own.flatMap((g) => g.rules))) {
        bots.push(bot);
        named.add(bot);
      }
      continue;
    }
    if (wildcardBlocks) bots.push(bot);
  }

  const blockingAgents = [...named];
  if (wildcardBlocks && bots.length > named.size) blockingAgents.push('*');

  // Only a vendor block that actually contains part of the ban changes the remediation. A
  // managed section that carries unrelated rules is none of this finding's business.
  const vendor = detectManagedRobots(robotsTxt);
  let managed: RobotsVerdict['managed'] = null;
  if (vendor && blockingAgents.length > 0) {
    const insideCount = blockingAgents.filter((a) => vendor.agents.has(a.toLowerCase())).length;
    if (insideCount > 0) {
      managed = {
        vendor: vendor.vendor,
        where: vendor.where,
        covers: insideCount === blockingAgents.length ? 'all' : 'some',
      };
    }
  }

  return {
    bots,
    viaWildcard: wildcardBlocks && bots.length > named.size,
    blockingAgents,
    managed,
  };
}
