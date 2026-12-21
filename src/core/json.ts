// Narrowing parsed JSON, which always arrives as `unknown`.

/** The value as a plain object, or null for anything else — arrays and null included. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
