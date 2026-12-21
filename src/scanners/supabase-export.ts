// The `--supabase <export.json>` input both scans accept: the result of the read-only audit
// query (`vibeward supabase-sql`) run by the owner inside their own project. It is the one
// way to see policies, grants and functions from the inside, without a key.

import { readFileSync } from 'node:fs';
import { analyzeSupabaseExport } from '../checks/supabase.js';
import { C, log } from '../core/terminal.js';
import type { Finding } from '../core/types.js';

/** Reads a --supabase JSON export and returns its findings; a file it cannot read is a warning. */
export function loadSupabaseExport(file: string): Finding[] {
  try {
    return analyzeSupabaseExport(JSON.parse(readFileSync(file, 'utf8')));
  } catch (err) {
    log(
      `${C.yellow}⚠ Could not read --supabase ${file}: ${err instanceof Error ? err.message : String(err)}${C.reset}`,
    );
    return [];
  }
}
