import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CannotRun } from './cannot-run';
import type { Claim } from './claim';

/**
 * The names rule, run after the contact rules: the names of private persons that a source's
 * descriptions write in their own words, replaced by `[name]` at the places a committed list gives.
 * The list holds no name: a permit, two hashes and the places.
 */
export const NAMES_RULE = 'contact-names/v1';
export const PRIVATE_NAMES_PATH = 'reference/known/private-names.json';
export const NAME_MARK = '[name]';

const hex = z.string().regex(/^[0-9a-f]{64}$/);
const place = z.number().int().nonnegative();
const listSchema = z.strictObject({
  entries: z.array(
    z.strictObject({
      permit: z.string().min(1),
      /** Of the description as the reader takes it from the source. */
      sha256: hex,
      /** Of the same description after the contact rules: the text `spans` counts in. */
      cut: hex,
      /** [start, end) of each name, in order. */
      spans: z.array(z.tuple([place, place]))
    })
  )
});
export type NameEntry = z.infer<typeof listSchema>['entries'][number];

export function readPrivateNames(repoRoot: string): NameEntry[] {
  try {
    return listSchema.parse(JSON.parse(readFileSync(join(repoRoot, PRIVATE_NAMES_PATH), 'utf8')))
      .entries;
  } catch (e) {
    throw new CannotRun(`${PRIVATE_NAMES_PATH}: ${(e as Error).message}`);
  }
}

const sha256 = (t: string): string => createHash('sha256').update(t).digest('hex');

function replaced(text: string, spans: NameEntry['spans']): string {
  let out = '';
  let done = 0;
  for (const [start, end] of spans) {
    if (start < done || end <= start || end > text.length)
      throw new CannotRun(`${PRIVATE_NAMES_PATH}: a place out of order or past the text`);
    out += text.slice(done, start) + NAME_MARK;
    done = end;
  }
  return out + text.slice(done);
}

/**
 * `given` are the claims as read, `cut` the same claims after the contact rules, in the same order.
 * A listed permit's description must be one the list holds, and every entry must meet one: anything
 * else stops the build, so that a changed text is read again.
 */
export function redactListed(
  given: Claim[],
  cut: Claim[],
  entries: NameEntry[]
): { claims: Claim[]; count: number } {
  const byPermit = new Map<string, NameEntry[]>();
  for (const e of entries) byPermit.set(e.permit, [...(byPermit.get(e.permit) ?? []), e]);
  const met = new Set<NameEntry>();
  const stop = (permit: string, why: string): never => {
    throw new CannotRun(`${NAMES_RULE}: permit ${permit}: ${why} (${PRIVATE_NAMES_PATH})`);
  };
  let count = 0;
  const claims = cut.map((c, i) => {
    const raw = given[i].values.description;
    const listed = byPermit.get(c.about.id);
    if (raw === undefined || !listed) return c;
    const hash = sha256(raw);
    const entry =
      listed.find((e) => e.sha256 === hash) ?? stop(c.about.id, 'its description is not listed');
    const text = c.values.description;
    if (sha256(text) !== entry.cut)
      stop(c.about.id, 'the contact rules give another text than the places were cut from');
    met.add(entry);
    count += entry.spans.length;
    return { ...c, values: { ...c.values, description: replaced(text, entry.spans) } };
  });
  const unmet = entries.find((e) => !met.has(e));
  if (unmet) stop(unmet.permit, 'a listed description is not in the source');
  return { claims, count };
}
