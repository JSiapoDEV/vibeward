// Runs every `*-test.ts` in this folder, each in its own process, in name order. Every suite
// runs even after one fails, so a single run reports all of them; the run fails if any did.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = import.meta.dirname;
const suites = readdirSync(dir)
  .filter((f) => f.endsWith('-test.ts'))
  .sort();

const failed: string[] = [];
for (const suite of suites) {
  console.log(`\n━━ ${suite}`);
  const run = spawnSync(
    process.execPath,
    ['--import', import.meta.resolve('tsx'), join(dir, suite)],
    {
      stdio: 'inherit',
    },
  );
  if (run.status !== 0) failed.push(suite);
}

console.log(
  failed.length === 0
    ? `\n✅  ${suites.length} suites passed\n`
    : `\n❌  ${failed.length} of ${suites.length} suites failed: ${failed.join(', ')}\n`,
);
process.exit(failed.length === 0 ? 0 : 1);
