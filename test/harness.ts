// What every suite shares. There is no test framework on purpose: a suite is a script that
// prints one line per assertion and its total, and exits non-zero when any assertion failed.
// `npm test` runs every `*-test.ts` in this folder through `test/run.ts`.

/**
 * Bound when this module loads, before any suite touches stdout. The prompt suite installs a
 * fake terminal that captures console.log, and a result written through it would vanish.
 */
const out = process.stdout.write.bind(process.stdout);

let pass = 0;
let fail = 0;

export function assert(cond: boolean, name: string): void {
  if (cond) {
    pass++;
    out(`  ✓ ${name}\n`);
  } else {
    fail++;
    out(`  ✗ ${name}\n`);
  }
}

/** Prints the suite's total and ends the process: 0 when everything passed, 1 otherwise. */
export function done(): never {
  out(`\n${fail === 0 ? '✅' : '❌'}  ${pass} passed, ${fail} failed\n\n`);
  process.exit(fail === 0 ? 0 : 1);
}
