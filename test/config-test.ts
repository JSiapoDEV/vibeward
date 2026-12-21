// vibeward.json: declared intent and suppressions.
// Synthetic data only: no real secrets, and nothing external is touched.

import { buildReport } from '../src/reporters/markdown.js';
import { checkWeb } from '../src/checks/web.js';
import { parsePage } from '../src/checks/page.js';
import type { Finding } from '../src/core/types.js';
import { parseConfig, applySuppressions, notApplicableChecks } from '../src/core/config.js';
import { assert, done } from './harness.js';
import { covered, goodHtml, goodFiles, ids } from './fixtures.js';

console.log('\n1. vibeward.json — declared intent and suppressions');
{
  // (a) Only website checks can be silenced. Security is not negotiable by config file.
  const bad = parseConfig(
    JSON.stringify({
      suppress: [
        { id: 'supabase_service_role', reason: 'lo miramos luego' },
        { id: 'web_missing_og', reason: 'landing privada' },
        { id: 'web_missing_canonical' },
        { id: 'web_typo_id', reason: 'x' },
      ],
    }),
  );
  assert(
    bad.config.suppress?.length === 1 && bad.config.suppress[0]!.id === 'web_missing_og',
    'only the valid website suppression survives',
  );
  assert(
    bad.warnings.some((w) => w.includes('supabase_service_role') && w.includes('never security')),
    'a security id is rejected loudly, never silently',
  );
  assert(
    bad.warnings.some((w) => w.includes('web_missing_canonical') && w.includes('reason')),
    'a suppression with no reason is rejected',
  );
  assert(
    bad.warnings.some((w) => w.includes('web_typo_id')),
    'a typo in an id is reported instead of looking like it worked',
  );
  assert(parseConfig('{ nope').warnings.length === 1, 'broken JSON warns instead of throwing');
  assert(
    parseConfig(JSON.stringify({ intent: { siteType: 'blog' } })).warnings.some((w) =>
      w.includes('siteType'),
    ),
    'an unknown siteType is rejected',
  );

  // (b) A suppressed finding is moved aside, never dropped, and security is untouchable
  // even if an id somehow got through validation.
  const secret: Finding = { id: 'x', label: 'Secret', severity: 'critical', why: 'w' };
  const og: Finding = {
    id: 'web_missing_og',
    label: 'OG',
    severity: 'medium',
    kind: 'web',
    why: 'w',
  };
  const split = applySuppressions([secret, og], {
    suppress: [
      { id: 'web_missing_og', reason: 'landing privada' },
      { id: 'x', reason: 'intento de silenciar seguridad' },
    ],
  });
  assert(split.kept.length === 1 && split.kept[0] === secret, 'the security finding stays');
  assert(
    split.suppressed.length === 1 && split.suppressed[0]!.reason === 'landing privada',
    'the website finding moves to `suppressed` with its reason attached',
  );

  // (c) The report must show a suppression, not hide it.
  const report = buildReport({
    target: 'https://x.test',
    dateISO: '2026-08-14',
    findings: [],
    rls: null,
    scanned: [covered('test', 'prueba')],
    lang: 'en',
    suppressed: split.suppressed,
    configPath: '/repo/vibeward.json',
  });
  assert(
    report.markdown.includes('1 suppression(s) in effect'),
    'the executive summary warns that the scope was narrowed',
  );
  assert(
    report.markdown.includes('Suppressed by configuration (1)') &&
      report.markdown.includes('landing privada'),
    'the suppressed check is listed with its declared reason',
  );

  // (d) Declaring intent does not mute the robots check — it inverts it.
  const partial = `User-agent: GPTBot\nDisallow: /\n\nUser-agent: ClaudeBot\nDisallow: /\n`;
  const declared = { intent: { aiCrawlers: 'blocked' as const } };
  const na = notApplicableChecks(declared);
  const blocked = checkWeb({
    pages: [parsePage(goodHtml('/', 'Inicio'), 'https://x.test/')],
    files: goodFiles({ robotsTxt: partial }),
    brokenAssets: [],
    jsBytes: 1000,
    consoleErrors: [],
    intent: declared.intent,
    notApplicable: na,
  });
  const blockedIds = ids(blocked);
  assert(
    !blockedIds.includes('web_robots_blocks_ai'),
    'declaring the block on purpose stops it being reported as a mistake',
  );
  assert(
    blockedIds.includes('web_ai_block_incomplete'),
    'and an INCOMPLETE block becomes the finding instead',
  );
  {
    const f = blocked.find((x) => x.id === 'web_ai_block_incomplete')!;
    assert(f.evidence!.includes('10 of 12'), 'it names how many crawlers still walk in');
  }
  assert(
    !ids(
      checkWeb({
        pages: [parsePage(goodHtml('/', 'Inicio'), 'https://x.test/')],
        files: goodFiles({ robotsTxt: 'User-agent: *\nDisallow: /' }),
        brokenAssets: [],
        jsBytes: 1000,
        consoleErrors: [],
        intent: declared.intent,
        notApplicable: na,
      }),
    ).includes('web_ai_block_incomplete'),
    'a complete block satisfies the declared intent',
  );
  assert(
    notApplicableChecks({}).has('web_ai_block_incomplete'),
    'without a declared intent the inverted check is "not applicable", never a silent pass',
  );

  // (e) siteType switches off a whole family with one line, and the report says why.
  const internal = notApplicableChecks({ intent: { siteType: 'internal' } });
  assert(
    internal.has('web_missing_sitemap') && internal.has('web_missing_og'),
    'an internal tool is not judged on discoverability',
  );
  assert(
    !internal.has('web_missing_alt') && !internal.has('web_broken_assets'),
    'but accessibility and broken assets still apply to an internal tool',
  );
  {
    const md = buildReport({
      target: 'https://x.test',
      dateISO: '2026-08-14',
      findings: [
        { id: 'web_missing_lang', label: 'No lang', severity: 'medium', kind: 'web', why: 'w' },
      ],
      rls: null,
      scanned: [covered('test', 'prueba')],
      lang: 'en',
      notApplicable: internal,
    }).markdown;
    assert(
      md.includes('not applicable') && md.includes('internal tool'),
      'the report shows "not applicable" with the reason, never a bare ✅',
    );
  }
}

done();
