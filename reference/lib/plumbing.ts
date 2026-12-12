/**
 * The only pipeline files the record's code may import. They are plumbing (files, locks, HTTP and
 * the raw cache); nothing here parses a source or decides what a row means.
 * reference/boundary.spec.ts holds every file under reference/ to this list.
 */
export const PLUMBING: readonly string[] = [
  'pipeline/lib/atomic.ts',
  'pipeline/lib/build-error.ts',
  'pipeline/lib/cache-root.ts',
  'pipeline/lib/http.ts',
  'pipeline/lib/lock.ts',
  'pipeline/lib/raw-rows.ts',
  'pipeline/lib/raw.ts'
];
