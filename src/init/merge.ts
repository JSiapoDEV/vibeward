// Merging vibeward's part into files the user already has: a marked block in a markdown file,
// and hook handlers in a JSON settings file. Never destructive — what the user wrote is kept,
// and a state that cannot be resolved safely is refused rather than guessed at.

import { asRecord } from '../core/json.js';
import { upgradeGuardCommand } from './binary.js';
import { guardHandlers } from './hooks.js';
import { MARKER_END, MARKER_START } from './templates.js';

/**
 * Replaces the delimited block, or appends it when the file has no markers yet. Returns null
 * when the markers are in a state this cannot resolve safely — an unterminated start, a stray
 * end, or two blocks. Any guess there deletes text somebody wrote: an orphan `vibeward:start`
 * followed by our own appended block turns the whole gap between them into "our block", and
 * the next run silently swallows it.
 */
export function mergeMarkers(existing: string, block: string): string | null {
  const start = existing.indexOf(MARKER_START);
  const strayEnd = existing.indexOf(MARKER_END);

  if (start < 0) {
    if (strayEnd >= 0) return null; // an end with no start: someone edited it by hand
    const base = existing.trimEnd();
    return base.length > 0 ? `${base}\n\n${block}\n` : `${block}\n`;
  }

  // More than one start marker is unresolvable, and checking for it BEFORE picking an end is
  // what makes that true. Searching only after the first end let a stray earlier
  // `vibeward:start` pair up with the real block's `vibeward:end`, so everything a person had
  // written between them was swallowed as "our block" and replaced.
  if (existing.indexOf(MARKER_START, start + MARKER_START.length) >= 0) return null;

  // Search from the start marker, never from position 0: an end that precedes it is not ours.
  const end = existing.indexOf(MARKER_END, start + MARKER_START.length);
  if (end < 0) return null;
  if (existing.indexOf(MARKER_END, end + MARKER_END.length) >= 0) return null; // two ends

  return existing.slice(0, start) + block + existing.slice(end + MARKER_END.length);
}

export type MergeOutcome = 'added' | 'upgraded' | 'unchanged';

/**
 * A hook group without vibeward's handlers, or null when nothing else was in it.
 *
 * Drops OUR handlers out of the group, not the whole group. Several hosts let one matcher group
 * hold a list of commands, so a user who put their own formatter beside our guard had it
 * deleted by a filter that worked at group granularity. Only when nothing but ours was in there
 * does the group itself go.
 */
function withoutOurHandlers(group: unknown): Record<string, unknown> | null {
  const record = asRecord(group);
  const handlers = record && Array.isArray(record.hooks) ? record.hooks : null;
  if (!handlers) return null;
  const foreign = handlers.filter((h) => guardHandlers({ hooks: [h] }).length === 0);
  return foreign.length > 0 ? { ...record, hooks: foreign } : null;
}

/**
 * Points every guard handler in `groups` at `command`. Assigned, never appended: `rendered` is
 * reused across the files of a multi-target install, and `+=` would stack the same flags once
 * per file.
 */
function setGuardCommand(groups: unknown[], command: string): void {
  for (const group of groups) {
    for (const handler of guardHandlers(group)) {
      if (typeof handler.command === 'string') handler.command = command;
      else if (typeof handler.bash === 'string') handler.bash = command;
    }
  }
}

/**
 * Adds our hooks to a settings file the user also owns, keeping every other setting exactly as
 * it was. Returns null when the file is not JSON we can safely rewrite — a settings file with
 * a typo in it is the user's problem to fix, not ours to reformat.
 *
 * Per event, our previous entries are dropped and the current ones appended, so a re-run is
 * how you update and never how you accumulate. Entries that are not ours are never touched:
 * the filter only removes handlers whose command runs `vibeward … guard`.
 */
export function mergeHookSettings(
  raw: string,
  rendered: Record<string, unknown>,
  guardCommand: string,
  /** The person picked a level in this run, so an old `--level` must not ride along. */
  levelChosen = false,
): { content: string; outcome: MergeOutcome } | null {
  let parsed: unknown;
  try {
    parsed = raw.trim() === '' ? {} : JSON.parse(raw);
  } catch {
    return null;
  }
  const settings = asRecord(parsed);
  if (!settings) return null;

  const before = JSON.stringify(settings);
  const block = asRecord(rendered.hooks) ?? {};
  const hooks = asRecord(settings.hooks) ?? {};
  let carriedLegacy = false;
  /**
   * Flags the user added to our command, carried across the rewrite.
   *
   * `upgradeGuardCommand` has always preserved them, but its result was read as a boolean and
   * thrown away: our handlers were dropped and the freshly rendered ones appended, flags and
   * all. That was survivable while a rewrite only happened to the rare legacy `@latest` hook.
   * Now every re-run raises the pin, so discarding them would silently turn a `--block` guard
   * back into a warning on the next update — enforcement quietly downgraded, in a file nobody
   * re-reads, by the command whose job is to keep the guard current.
   */
  let carriedFlags = '';

  // Sibling keys the host requires alongside `hooks` — Cursor and Copilot both version their
  // manifest. Only ever filled in when absent: if the user pinned a different version, that is
  // their file and their decision.
  for (const [key, value] of Object.entries(rendered)) {
    if (key === 'hooks') continue;
    if (settings[key] === undefined) settings[key] = value;
  }

  for (const [event, groups] of Object.entries(block)) {
    const existing = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
    const kept: unknown[] = [];

    for (const group of existing) {
      const ours = guardHandlers(group);
      if (ours.length === 0) {
        kept.push(group);
        continue;
      }
      // A hook written by an older vibeward runs an older pin, or — before pinning existed —
      // `npx vibeward@latest guard`. Noting it here is what tells the user their install is
      // being brought forward rather than merely rewritten.
      for (const handler of ours) {
        const upgraded = upgradeGuardCommand(
          String(handler.command ?? handler.bash ?? ''),
          guardCommand,
        );
        if (upgraded) {
          carriedLegacy = true;
          if (!carriedFlags) {
            carriedFlags = upgraded.slice(guardCommand.length);
            if (levelChosen) carriedFlags = carriedFlags.replace(/\s+--level(?:\s+\S+)?/g, '');
          }
        }
      }
      const foreign = withoutOurHandlers(group);
      if (foreign) kept.push(foreign);
    }

    const incoming = Array.isArray(groups) ? groups : [groups];
    if (carriedFlags) setGuardCommand(incoming, guardCommand + carriedFlags);
    hooks[event] = [...kept, ...incoming];
  }

  settings.hooks = hooks;
  const content = `${JSON.stringify(settings, null, 2)}\n`;
  if (JSON.stringify(settings) === before) return { content: raw, outcome: 'unchanged' };
  return { content, outcome: carriedLegacy ? 'upgraded' : 'added' };
}

/**
 * Takes vibeward's own hooks out of the shared `.claude/settings.json`, now that the project
 * install writes them to `settings.local.json`. Only handlers vibeward wrote are removed; the
 * rest of the file is left exactly as the user had it. Returns true when it changed the file.
 */
export function removeOurHooks(raw: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const settings = parsed as Record<string, unknown>;
  const hooks = settings.hooks;
  if (typeof hooks !== 'object' || hooks === null) return null;
  let changed = false;
  for (const [event, groups] of Object.entries(hooks as Record<string, unknown>)) {
    if (!Array.isArray(groups)) continue;
    const kept: unknown[] = [];
    for (const group of groups) {
      if (guardHandlers(group).length === 0) {
        kept.push(group);
        continue;
      }
      changed = true;
      const foreign = withoutOurHandlers(group);
      if (foreign) kept.push(foreign);
    }
    if (kept.length > 0) (hooks as Record<string, unknown>)[event] = kept;
    else delete (hooks as Record<string, unknown>)[event];
  }
  if (!changed) return null;
  if (Object.keys(hooks).length === 0) delete settings.hooks;
  return `${JSON.stringify(settings, null, 2)}\n`;
}
