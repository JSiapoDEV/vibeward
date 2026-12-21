// What init writes for the guard: the pinned command, its age, re-runs and the vendored copy.
// Synthetic data only: no real secrets, and nothing external is touched.

import {
  findOnPath,
  pinnedNpxGuard,
  resolveGuard,
  upgradeGuardCommand,
  vendorGuard,
  vendorPath,
} from '../src/init/binary.js';
import { hookFile } from '../src/init/hooks.js';
import { mergeHookSettings } from '../src/init/merge.js';
import { HOSTS } from '../src/guard/capabilities.js';
import type { Moment } from '../src/guard/verdict.js';
import { RELEASED, VERSION, ageInDays, stalenessNotice } from '../src/core/version.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { assert, done } from './harness.js';

const ALL_MOMENTS: Moment[] = ['prompt', 'action', 'content'];

console.log('\n1. Guard hook command — never @latest in a settings.json');
{
  const bin = join(tmpdir(), `vibeward-bin-${process.pid}`);
  const npxCache = join(tmpdir(), `_npx`, `deadbeef`, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  mkdirSync(npxCache, { recursive: true });
  const exe = process.platform === 'win32' ? 'vibeward.CMD' : 'vibeward';
  writeFileSync(join(bin, exe), '#!/bin/sh\n');
  writeFileSync(join(npxCache, exe), '#!/bin/sh\n');

  assert(findOnPath('vibeward', { PATH: bin }) === join(bin, exe), 'finds a binary on PATH');
  assert(findOnPath('vibeward', { PATH: '' }) === null, 'no PATH means no binary');
  assert(
    findOnPath('vibeward', { PATH: tmpdir() }) === null,
    'a directory without the binary resolves to null',
  );

  // The one that would silently break every future prompt: `npx vibeward@latest init` puts
  // its own temporary extraction on PATH, and that copy is gone by the next prompt.
  assert(
    findOnPath('vibeward', { PATH: npxCache }) === null,
    'ignores the npx cache — that copy does not survive the run',
  );
  assert(
    findOnPath('vibeward', { PATH: `${npxCache}${delimiter}${bin}` }) === join(bin, exe),
    'skips the npx cache and keeps looking down PATH',
  );

  assert(
    resolveGuard({ PATH: bin }).command === 'vibeward guard',
    'an installed binary is what the hook runs',
  );

  const fallback = resolveGuard({ PATH: '' });
  assert(fallback.binary === null, 'no binary found means the npx fallback');
  assert(
    fallback.command.startsWith('npx vibeward@') && !fallback.command.includes('@latest'),
    'the fallback is pinned to a version, never @latest',
  );
  assert(
    fallback.timeout > resolveGuard({ PATH: bin }).timeout,
    'the npx fallback gets the longer timeout — a cold download needs it',
  );

  // Every host's manifest, not just Claude Code's: `@latest` reaching any settings file is
  // the failure, and there are seven files it could reach now.
  for (const ctx of [
    { guardCommand: 'vibeward guard', guardTimeout: 10, moments: ALL_MOMENTS },
    { guardCommand: pinnedNpxGuard('9.9.9'), guardTimeout: 60, moments: ALL_MOMENTS },
  ]) {
    for (const host of HOSTS) {
      if (!host.hooks) continue;
      const rendered = hookFile(host, ctx, ALL_MOMENTS);
      // The GUARD command is what must never float: it runs on every turn, and `@latest`
      // there means executing whatever was published last, unreviewed. The `regenerate with
      // npx vibeward@latest init` hint in the header comment is a different thing — a human
      // running init on purpose — and is deliberately allowed to float.
      assert(
        !/vibeward@latest\s+guard/.test(rendered),
        `${host.id}: the guard command is never @latest (${ctx.guardCommand})`,
      );
      assert(
        rendered.includes(ctx.guardCommand),
        `${host.id}: the rendered hook actually runs the resolved command`,
      );
    }
  }

  // Migrating the hooks an older vibeward already wrote.
  assert(
    upgradeGuardCommand('npx vibeward@latest guard', 'vibeward guard') === 'vibeward guard',
    'a legacy @latest hook is repointed at the binary',
  );
  assert(
    upgradeGuardCommand('npx vibeward@latest guard --block', 'vibeward guard') ===
      'vibeward guard --block',
    'flags the user added survive the upgrade',
  );
  assert(
    upgradeGuardCommand('vibeward guard', 'vibeward guard') === null,
    'an already-migrated hook is left alone',
  );
  assert(
    upgradeGuardCommand('/opt/mine/vibeward guard', 'vibeward guard') === null,
    'a hand-written command is never rewritten',
  );
  // A pin is no longer a choice anybody made — `init` writes one for everybody, because
  // nothing recommends a global install any more. Leaving it untouchable would freeze every
  // user's rules at whatever shipped the day they ran init.
  assert(
    upgradeGuardCommand('npx vibeward@0.3.0 guard', pinnedNpxGuard()) === pinnedNpxGuard(),
    'an older pin is raised on re-run, which is what makes `init` an update path',
  );
  assert(
    upgradeGuardCommand('npx vibeward@0.3.0 guard --block', pinnedNpxGuard()) ===
      `${pinnedNpxGuard()} --block`,
    'and the flags the user added survive that too',
  );
  assert(
    upgradeGuardCommand(`npx vibeward@${VERSION} guard`, pinnedNpxGuard()) === null,
    'a hook already on this version is left alone',
  );
  // Running an old `init` from an npx cache must not drag a newer hook backwards.
  assert(
    upgradeGuardCommand('npx vibeward@99.0.0 guard', pinnedNpxGuard()) === null,
    'a newer pin is never downgraded',
  );
  assert(
    upgradeGuardCommand('npx vibeward@2.0.0-beta.1 guard', pinnedNpxGuard()) === null,
    'a prerelease pin is not ours to reason about',
  );
}

console.log('\n2. Staleness notice — a pinned copy that knows its own age');
{
  const day = 24 * 60 * 60 * 1000;
  const released = Date.parse(`${RELEASED}T00:00:00Z`);
  const at = (days: number): Date => new Date(released + days * day);

  assert(ageInDays(at(0)) === 0, 'a fresh build is 0 days old');
  assert(ageInDays(at(45)) === 45, 'age counts whole days');
  assert(ageInDays(new Date(), 'not-a-date') === null, 'an unparseable date is null, not NaN');

  assert(stalenessNotice(at(0)) === null, 'says nothing on release day');
  assert(stalenessNotice(at(59)) === null, 'says nothing at 59 days');
  assert(stalenessNotice(at(60)) !== null, 'speaks up at 60 days');

  const old = stalenessNotice(at(200)) ?? '';
  assert(old.includes('6 months'), 'reports the age in months once it is months');
  assert(old.includes(VERSION) && old.includes(RELEASED), 'names the version and its date');
  // The command has to update the thing that is stale. The guard is a version pinned inside
  // a settings.json, which no package manager touches — only re-running init rewrites it.
  assert(old.includes('npx vibeward@latest init'), 'gives the one command that fixes it');
  assert(!old.includes('npm i -g'), 'and not a global install, which nothing recommends now');
  // It has no network, so it must not pretend to know a newer version exists.
  assert(
    !/new(er)? version (is )?available/i.test(old),
    'claims only what it can know offline: its own age, not that an update exists',
  );

  // VERSION lives in three places — package.json, this constant, and the plugin manifest
  // that the build derives from package.json. They are hand-maintained in two of them, and
  // a release tag is checked against package.json by publish-plugin.yml. A mismatch there
  // fails the release at the worst possible moment: after the tag is already public.
  {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    assert(pkg.version === VERSION, `package.json ${pkg.version} matches VERSION ${VERSION}`);
  }

  // The constant is hand-maintained next to VERSION. These catch the two ways that rots.
  assert(ageInDays() !== null, 'RELEASED in the shipped build actually parses');
  assert((ageInDays() ?? -1) >= 0, 'RELEASED is not in the future');

  // The third way it rots, and the one that shipped: v0.7.0 went out with v0.6.2's date, and
  // every fresh install told its user it was three months old. The release checklist reliably
  // moves METHODOLOGY.md's "tagged commit for vX (released D)" line, so RELEASED is held to it.
  // scripts/check-release-date.mjs catches a release that forgets both, at `npm publish`.
  {
    const methodology = readFileSync(new URL('../METHODOLOGY.md', import.meta.url), 'utf8');
    const stated =
      /tagged commit for \*\*v([^*]+)\*\*\s+\(`src\/core\/version\.ts:\d+`, released `([^`]+)`\)/.exec(
        methodology,
      );
    assert(stated !== null, 'METHODOLOGY.md states the version and date its figures come from');
    assert(
      stated?.[1] === VERSION,
      `METHODOLOGY.md describes v${stated?.[1]}, the build is v${VERSION}`,
    );
    assert(
      stated?.[2] === RELEASED,
      `METHODOLOGY.md says released ${stated?.[2]}, RELEASED is ${RELEASED}`,
    );
  }
}

console.log('\n3. Re-running init raises the pin without disarming the guard');
{
  // Found by running the real CLI, not by a unit test: `upgradeGuardCommand` preserves the
  // flags a user added, and the caller read its result as a boolean and threw the string
  // away — our handlers were dropped and the freshly rendered ones appended. Harmless while
  // only a rare legacy `@latest` hook was ever rewritten. Now every re-run raises the pin, so
  // it meant `--block` came off on the next update: a guard silently demoted from blocking to
  // warning, in a file nobody re-reads.
  const settings = (command: string): string =>
    JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command, timeout: 60, vibeward: 'vibeward v0.3.0' }] },
        ],
      },
    });

  const rendered = {
    hooks: {
      UserPromptSubmit: [
        {
          hooks: [
            {
              type: 'command',
              command: pinnedNpxGuard(),
              timeout: 60,
              vibeward: `vibeward v${VERSION}`,
            },
          ],
        },
      ],
    },
  };

  const blocking = mergeHookSettings(
    settings('npx vibeward@0.3.0 guard --block'),
    structuredClone(rendered),
    pinnedNpxGuard(),
  );
  assert(blocking?.outcome === 'upgraded', 'an older pin is reported as an upgrade');
  assert(
    (blocking?.content ?? '').includes(`${pinnedNpxGuard()} --block`),
    'and --block survives it, so a blocking guard stays blocking',
  );

  const plain = mergeHookSettings(
    settings('npx vibeward@0.3.0 guard'),
    structuredClone(rendered),
    pinnedNpxGuard(),
  );
  assert(
    (plain?.content ?? '').includes(pinnedNpxGuard()) && !(plain?.content ?? '').includes('0.3.0'),
    'a hook with no flags is raised to the current pin',
  );

  // A user's own hook sitting beside ours is not ours to touch, upgrade or otherwise.
  const foreign = JSON.stringify({
    hooks: {
      UserPromptSubmit: [
        { hooks: [{ type: 'command', command: 'npx vibeward@0.3.0 guard' }] },
        { hooks: [{ type: 'command', command: 'my-own-linter' }] },
      ],
    },
  });
  const kept = mergeHookSettings(foreign, structuredClone(rendered), pinnedNpxGuard());
  assert((kept?.content ?? '').includes('my-own-linter'), "somebody else's hook is preserved");

  // Idempotence: the same rendered object is reused across the files of a multi-target
  // install, so appending rather than assigning would stack the flags once per file.
  const shared = structuredClone(rendered);
  const first = mergeHookSettings(
    settings('npx vibeward@0.3.0 guard --block'),
    shared,
    pinnedNpxGuard(),
  );
  const second = mergeHookSettings(
    settings('npx vibeward@0.3.0 guard --block'),
    shared,
    pinnedNpxGuard(),
  );
  assert(
    first?.content === second?.content && !(second?.content ?? '').includes('--block --block'),
    'merging twice with one rendered manifest does not stack the flags',
  );
}

console.log('\n4. The vendored guard copy — a fast hook without a global install');
{
  // Removing the global install left every hook on a pinned npx, measured at 2.06s per
  // prompt against 0.13s for a local file. `init` writes that file itself now, and these are
  // the properties that make it safe to point a per-prompt hook at it.
  const home = mkdtempSync(join(tmpdir(), 'vibeward-home-'));

  const resolved = vendorGuard(home);
  // `bin/vibeward.mjs` is a build artifact, absent in a fresh clone until `build:plugin`
  // runs. Returning null there is the contract, not a failure — so the suite asserts that
  // branch instead of going red on a checkout nobody has built yet. CI builds it first, so
  // the real path below is always the one exercised there.
  if (resolved === null) {
    assert(true, 'no bundle built: vendoring declines, as it must (run npm run build:plugin)');
  } else {
    assert(
      resolved.binary === vendorPath(home),
      'it lands under ~/.vibeward/<version>/, one directory per version',
    );
    assert(
      resolved.command === `node "${vendorPath(home)}" guard`,
      'and the hook runs it directly — no npx, nothing to resolve',
    );
    assert(resolved.timeout === 10, 'with the short timeout a local file earns');
    assert(existsSync(vendorPath(home)), 'the copy is really on disk');

    // Idempotent: re-running init must not depend on the directory being absent.
    assert(vendorGuard(home)?.command === resolved.command, 'vendoring twice is the same answer');

    // A copy that cannot be made must never become a hook. A broken hook fails on every prompt
    // and fails quietly, which is worse than a slow one.
    const blocked = join(mkdtempSync(join(tmpdir(), 'vibeward-ro-')), 'file-not-a-dir');
    writeFileSync(blocked, 'not a directory');
    assert(vendorGuard(blocked) === null, 'a home it cannot write to falls back instead of lying');

    // Raising a vendored hook, which is the whole update path for it.
    const older = `node "${vendorPath(home, '0.3.0')}" guard`;
    assert(
      upgradeGuardCommand(older, resolved.command) === resolved.command,
      'an older vendored copy is raised on re-run',
    );
    assert(
      upgradeGuardCommand(`${older} --block`, resolved.command) === `${resolved.command} --block`,
      'and --block survives, so a blocking guard is never quietly demoted',
    );
    assert(
      upgradeGuardCommand(vendorPath(home, '99.0.0'), resolved.command) === null &&
        upgradeGuardCommand(`node "${vendorPath(home, '99.0.0')}" guard`, resolved.command) ===
          null,
      'a newer vendored copy is never downgraded',
    );
    // The shape is what marks it as ours, not the mere fact of being an absolute path.
    assert(
      upgradeGuardCommand('node "/opt/mine/vibeward.mjs" guard', resolved.command) === null,
      'a path somebody typed themselves is still theirs',
    );
  }
}

done();
