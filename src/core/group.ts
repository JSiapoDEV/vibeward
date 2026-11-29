// One finding per rule, however many places it fired in.
//
// The checks report one finding per place, which is what a SARIF consumer wants: one alert per
// line. A person reading the report wants the opposite. Measured on 27 public apps built with
// Lovable, v0 and Bolt, an app with Supabase migrations got between a hundred and 1,500 findings,
// most of them the same rule on another table or another migration: one app had 332 copies of
// the same open policy. A list like that is not read, and the one finding that differs from the
// rest is lost in it.
//
// So repeated findings are folded here, after the scan and after translation: same severity,
// same wording once the names in backticks are set aside, and the same advice. The places are
// kept, every one of them, in `instances`.

import { isWeb, type Finding, type FindingInstance } from './types.js';

/** `text` split into plain runs (even indexes) and backticked names (odd indexes). */
function parts(text: string): string[] {
  return text.split(/(`[^`]*`)/);
}

/** The wording with every backticked name blanked: what two findings of one rule share. */
function shape(text: string | undefined): string {
  return parts(text ?? '')
    .map((p, i) => (i % 2 === 1 ? '`…`' : p))
    .join('');
}

/**
 * The common wording of a group: a name every finding shares is kept (`SECURITY DEFINER`),
 * a name that changes from one to the next (the table, the policy) becomes `…`.
 */
function commonText(texts: string[]): string {
  const split = texts.map(parts);
  return split[0]!
    .map((p, i) => (i % 2 === 1 && split.some((s) => s[i] !== p) ? '`…`' : p))
    .join('');
}

/** The rule's id: each place's id without its table or file, then what all of them share. */
function ruleId(group: Finding[]): string {
  const bare = group.map((f) => {
    const tail = [f.meta?.table, f.source?.split(/[: ]/)[0]]
      .filter((t): t is string => Boolean(t))
      .map((t) => `_${t.replace(/[^A-Za-z0-9]/g, '_').toLowerCase()}`);
    const hit = tail.find((t) => f.id.toLowerCase().endsWith(t) && f.id.length > t.length);
    return hit ? f.id.slice(0, f.id.length - hit.length) : f.id;
  });
  if (bare.every((id) => id === bare[0])) return bare[0]!;
  const words = bare.map((id) => id.split('_'));
  const shared: string[] = [];
  for (let i = 0; words.every((w) => i < w.length && w[i] === words[0]![i]); i++) {
    shared.push(words[0]![i]!);
  }
  return shared.length > 0 ? shared.join('_') : group[0]!.id;
}

/** Repeated security findings folded into one per rule, in the order each rule first fired. */
export function groupRepeated(findings: Finding[]): Finding[] {
  const groups = new Map<string, Finding[]>();
  const order: (Finding | string)[] = [];
  for (const f of findings) {
    if (isWeb(f)) {
      order.push(f);
      continue;
    }
    const key = `${f.severity}\u0000${shape(f.label)}\u0000${shape(f.why)}`;
    const group = groups.get(key);
    if (group) group.push(f);
    else {
      groups.set(key, [f]);
      order.push(key);
    }
  }
  return order.map((entry) => {
    if (typeof entry !== 'string') return entry;
    const group = groups.get(entry)!;
    if (group.length === 1) return group[0]!;
    const first = group[0]!;
    const instances: FindingInstance[] = group.map((f) => ({
      id: f.id,
      label: f.label,
      ...(f.source !== undefined ? { source: f.source } : {}),
      ...(f.evidence !== undefined ? { evidence: f.evidence } : {}),
    }));
    // The first place's table would name one table for a group of them; the places name all.
    const meta = { ...first.meta };
    delete meta.table;
    // The prose of the first place can name its table; the group's names only what all share.
    const prose = (key: 'impact' | 'exploit') => {
      const texts = group.map((f) => f[key]).filter((t): t is string => t !== undefined);
      return texts.length === group.length ? { [key]: commonText(texts) } : {};
    };
    return {
      ...first,
      id: ruleId(group),
      label: commonText(group.map((f) => f.label)),
      ...prose('impact'),
      ...prose('exploit'),
      meta: { ...meta, count: group.length },
      instances,
    };
  });
}
