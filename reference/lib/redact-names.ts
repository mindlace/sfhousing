import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CannotRun } from './cannot-run';
import { thingKey, type Claim } from './claim';

/**
 * The names rule, run after the contact rules: the names of private persons that a source's
 * descriptions write in their own words, replaced by `[name]` at the places a committed list gives.
 * The list holds no name: a permit or a Planning case, two hashes and the places.
 */
export const NAMES_RULE = 'contact-names/v1';
export const PRIVATE_NAMES_PATH = 'reference/known/private-names.json';
export const NAME_MARK = '[name]';

const hex = z.string().regex(/^[0-9a-f]{64}$/);
const place = z.number().int().nonnegative();
const places = {
  /** Of the description as the reader takes it from the source. */
  sha256: hex,
  /** Of the same description after the contact rules: the text `spans` counts in. */
  cut: hex,
  /** [start, end) of each name, in order. */
  spans: z.array(z.tuple([place, place]))
};
const id = z.string().min(1);
const listSchema = z.strictObject({
  entries: z.array(
    z.union([
      z.strictObject({ permit: id, case: z.undefined().optional(), ...places }),
      z.strictObject({ case: id, permit: z.undefined().optional(), ...places })
    ])
  )
});
export type NameEntry = z.infer<typeof listSchema>['entries'][number];

/** The key of the thing an entry is of, as `thingKey` writes it. */
export function listedThing(e: NameEntry): string {
  return e.case === undefined
    ? thingKey({ type: 'permit', id: e.permit })
    : thingKey({ type: 'case', id: e.case });
}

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
 * The list, over the sources of one build: a description that stands in two sources loses the same
 * names in both. A listed permit's or case's description must be one the list holds, in every
 * source, and every entry must meet one in some source: anything else stops the build, so that a
 * changed text is read again.
 */
export class ListedNames {
  private readonly byThing = new Map<string, NameEntry[]>();
  private readonly met = new Set<NameEntry>();

  constructor(private readonly entries: NameEntry[]) {
    for (const e of entries) {
      const thing = listedThing(e);
      this.byThing.set(thing, [...(this.byThing.get(thing) ?? []), e]);
    }
  }

  private stop(thing: string, why: string): never {
    const named = thing.replace(':', ' ');
    throw new CannotRun(`${NAMES_RULE}: ${named}: ${why} (${PRIVATE_NAMES_PATH})`);
  }

  /** `given` are one source's claims as read, `cut` the same claims after the contact rules, in
   *  the same order. */
  redact(given: Claim[], cut: Claim[]): { claims: Claim[]; count: number } {
    let count = 0;
    const claims = cut.map((c, i) => {
      const raw = given[i].values.description;
      const thing = thingKey(c.about);
      const listed = this.byThing.get(thing);
      if (raw === undefined || !listed) return c;
      const hash = sha256(raw);
      const entry =
        listed.find((e) => e.sha256 === hash) ?? this.stop(thing, 'its description is not listed');
      const text = c.values.description;
      if (sha256(text) !== entry.cut)
        this.stop(thing, 'the contact rules give another text than the places were cut from');
      this.met.add(entry);
      count += entry.spans.length;
      return { ...c, values: { ...c.values, description: replaced(text, entry.spans) } };
    });
    return { claims, count };
  }

  /** After the last source. */
  end(): void {
    const unmet = this.entries.find((e) => !this.met.has(e));
    if (unmet) this.stop(listedThing(unmet), 'a listed description is in no source');
  }
}
