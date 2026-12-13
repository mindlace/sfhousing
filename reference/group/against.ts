import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import { permitNumberOf, type DerivedItem } from '../lib/claim';
import type { AgainstResult } from './report';
import { thingKey } from './things';

/** The build's project histories, read as a file: only the fields the comparison needs. */
const historiesSchema = z.object({
  schema: z.literal(1),
  histories: z.array(
    z.object({
      id: z.string().min(1),
      sources: z.array(
        z.object({ dataset: z.string(), id: z.string(), key: z.string().optional() })
      )
    })
  )
});

const EXAMPLES = 50;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A source's thing: the permit when its id reads as a permit number, the case otherwise. */
const keyOfSource = (id: string): string => {
  const n = permitNumberOf(id);
  return n !== null ? `permit:${n}` : thingKey({ type: 'case', id });
};

/** Each member item's thing key with its project. */
export function projectsOfMembers(members: Iterable<DerivedItem>): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of members) if (m.link) out.set(thingKey(m.about), m.link.id);
  return out;
}

/**
 * The build's histories beside the projects here. A history with fewer than two things held here
 * is left out. agree: its things are in one project here; splitHere: in several; joinedHere:
 * projects here holding things of two or more histories; examples: the first 50 differences, by
 * history id.
 */
export function against(
  file: unknown,
  projectOfThing: (key: string) => string | null
): AgainstResult {
  const parsed = historiesSchema.safeParse(file);
  if (!parsed.success)
    throw new CannotRun(
      `project-histories.json: ${parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join('.') || '(file)'}: ${i.message}`)
        .join('; ')}`
    );
  const { histories } = parsed.data;
  let matched = 0;
  let agree = 0;
  let splitHere = 0;
  const differences: { history: string; text: string }[] = [];
  const historiesIn = new Map<string, Set<string>>();
  for (const h of histories) {
    const held = new Map<string, string>();
    for (const s of h.sources) {
      const k = keyOfSource(s.id);
      const p = projectOfThing(k);
      if (p !== null) held.set(k, p);
    }
    if (held.size < 2) continue;
    matched++;
    const projects = new Set(held.values());
    for (const p of projects) {
      const set = historiesIn.get(p) ?? new Set<string>();
      set.add(h.id);
      historiesIn.set(p, set);
    }
    if (projects.size === 1) {
      agree++;
      continue;
    }
    splitHere++;
    const things = [...held]
      .sort((x, y) => cmp(x[0], y[0]))
      .map(([k, p]) => `${k} (${p})`)
      .join(', ');
    differences.push({ history: h.id, text: `${h.id} split here: ${things}` });
  }
  let joinedHere = 0;
  for (const [project, set] of historiesIn) {
    if (set.size < 2) continue;
    joinedHere++;
    const [first, ...others] = [...set].sort(cmp);
    differences.push({
      history: first,
      text: `${first} joined here with ${others.join(', ')} in ${project}`
    });
  }
  differences.sort((x, y) => cmp(x.history, y.history) || cmp(x.text, y.text));
  return {
    histories: histories.length,
    matched,
    agree,
    splitHere,
    joinedHere,
    examples: differences.slice(0, EXAMPLES).map((d) => d.text)
  };
}
