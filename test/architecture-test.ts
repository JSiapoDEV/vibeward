// The layers of src/ and the one direction they may depend on each other in.
//
//   cli.ts ─▶ scanners/ · guard/ · init/ ─▶ reporters/ ─▶ checks/ ─▶ http/ ─▶ core/
//
// A rule in checks/ cannot know which command called it, a reporter cannot run a check, and
// core/ knows nothing about the rest. The table below is the whole contract; this suite reads
// every import in src/ and fails on any arrow that points the other way, and on any cycle.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';

let pass = 0;
let fail = 0;

function assert(cond: boolean, name: string): void {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}`);
  }
}

type Layer = 'cli' | 'scanners' | 'guard' | 'init' | 'reporters' | 'checks' | 'http' | 'core';

/** What each layer may import, besides itself. */
const MAY_IMPORT: Record<Layer, Layer[]> = {
  cli: ['scanners', 'guard', 'init', 'reporters', 'checks', 'http', 'core'],
  // The three commands. None imports another, except the installer, which installs the guard.
  scanners: ['reporters', 'checks', 'http', 'core'],
  guard: ['checks', 'core'],
  init: ['guard', 'reporters', 'core'],
  // Presentation of what the checks found: it may name their result types, never run them.
  reporters: ['checks', 'core'],
  checks: ['http', 'core'],
  http: ['core'],
  core: [],
};

const SRC = join(import.meta.dirname, '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

function layerOf(file: string): Layer {
  const rel = relative(SRC, file);
  return rel === 'cli.ts' ? 'cli' : (rel.split(/[\\/]/)[0] as Layer);
}

/** Every relative import of a file — static, type-only and dynamic — as a path under src/. */
function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const specifiers = [...text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*)['"](\.[^'"]+)['"]/g)];
  return specifiers.map((m) => normalize(join(dirname(file), m[1]!.replace(/\.js$/, '.ts'))));
}

const files = sourceFiles(SRC);
const graph = new Map(files.map((f) => [f, importsOf(f)]));
const name = (f: string): string => relative(SRC, f);

console.log('\n1. Every layer is one of the known ones');
{
  const unknown = files.filter((f) => !(layerOf(f) in MAY_IMPORT));
  assert(
    unknown.length === 0,
    `no file outside the known layers${unknown.length ? `: ${unknown.map(name).join(', ')}` : ''}`,
  );
  assert(files.length > 50, `the walk found the source (${files.length} files)`);
}

console.log('\n2. Imports only point down');
{
  for (const layer of Object.keys(MAY_IMPORT) as Layer[]) {
    const wrong: string[] = [];
    for (const [file, imports] of graph) {
      if (layerOf(file) !== layer) continue;
      for (const target of imports) {
        const to = layerOf(target);
        if (to !== layer && !MAY_IMPORT[layer].includes(to)) {
          wrong.push(`${name(file)} → ${name(target)}`);
        }
      }
    }
    const allowed = MAY_IMPORT[layer].length
      ? `imports only ${MAY_IMPORT[layer].join(', ')}`
      : 'imports nothing from the other layers';
    assert(wrong.length === 0, `${layer} ${allowed}${wrong.map((w) => `\n      ${w}`).join('')}`);
  }
}

console.log('\n3. Every import resolves to a file in src/');
{
  const missing = [...graph].flatMap(([file, imports]) =>
    imports.filter((t) => !graph.has(t)).map((t) => `${name(file)} → ${name(t)}`),
  );
  assert(
    missing.length === 0,
    `no import of a missing file${missing.length ? `: ${missing.join(', ')}` : ''}`,
  );
}

console.log('\n4. No file depends on itself through others');
{
  const cycles: string[] = [];
  const state = new Map<string, 'open' | 'done'>();
  const path: string[] = [];
  const visit = (file: string): void => {
    state.set(file, 'open');
    path.push(file);
    for (const next of graph.get(file) ?? []) {
      if (state.get(next) === 'open') {
        cycles.push([...path.slice(path.indexOf(next)), next].map(name).join(' → '));
      } else if (!state.has(next)) {
        visit(next);
      }
    }
    path.pop();
    state.set(file, 'done');
  };
  for (const file of graph.keys()) if (!state.has(file)) visit(file);
  assert(
    cycles.length === 0,
    `no import cycle${cycles.length ? `\n      ${cycles.join('\n      ')}` : ''}`,
  );
}

console.log(`\n${fail === 0 ? '✅' : '❌'}  ${pass} passed, ${fail} failed\n`);
if (fail > 0) process.exit(1);
