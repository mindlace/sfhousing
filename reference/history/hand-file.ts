import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';

/**
 * The entries of a hand-written file, `{ <list>: [...] }`; none while it is absent. A file that is
 * not as `entry` says, or holds two entries of one name, is CannotRun naming the file.
 */
export function readHandFile<T>(
  repoRoot: string,
  path: string,
  list: string,
  entry: z.ZodType<T>,
  nameOf: (e: T) => string
): T[] {
  const file = join(repoRoot, path);
  if (!existsSync(file)) return [];
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new CannotRun(`${path}: not JSON (${(e as Error).message})`);
  }
  const parsed = z.strictObject({ [list]: z.array(entry) }).safeParse(json);
  if (!parsed.success)
    throw new CannotRun(
      `${path}: ` + parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
    );
  const entries = parsed.data[list];
  const seen = new Set<string>();
  for (const e of entries) {
    const name = nameOf(e);
    if (seen.has(name)) throw new CannotRun(`${path}: ${name} is read twice`);
    seen.add(name);
  }
  return entries;
}
