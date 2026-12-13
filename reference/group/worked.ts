import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import type { Subject } from '../lib/claim';
import type { KnownPair } from './known';
import { RELATIONS, type Relation } from './questions';
import { thingKey } from './things';

export const WORKED_DIR = 'reference/worked';

export interface Doc {
  title: string;
  publisher: string;
  url: string;
  retrieved: string;
  sha256: string | null;
  text: string | null;
}
export interface WorkedCase {
  id: string;
  title: string;
  why: string;
  written: string;
  /** Every record the reader weighed at the site. */
  records: Subject[];
  /** The grouping: each inner list is one project. */
  projects: Subject[][];
  relations: { a: Subject; b: Subject; relation: Relation; document: Doc; quote: string }[];
  status: 'holds' | 'open';
  note: string | null;
}

const text = z.string().min(1);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a day YYYY-MM-DD');
const subject = z.strictObject({
  type: z.enum(['permit', 'case', 'building', 'lot', 'city', 'project']),
  id: text
});
const doc = z.strictObject({
  title: text,
  publisher: text,
  url: z.string().url(),
  retrieved: day,
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/, 'must be a sha256 in hex')
    .nullable(),
  text: z.string().nullable()
});

export const workedSchema: z.ZodType<WorkedCase> = z
  .strictObject({
    id: text,
    title: text,
    why: text,
    written: day,
    records: z.array(subject).min(1),
    projects: z.array(z.array(subject).min(1)),
    relations: z.array(
      z.strictObject({
        a: subject,
        b: subject,
        relation: z.enum(RELATIONS),
        document: doc,
        quote: text
      })
    ),
    status: z.enum(['holds', 'open']),
    note: z.string().nullable()
  })
  .superRefine((c, ctx) => {
    const held = new Set(c.records.map(thingKey));
    const where = new Map<string, number>();
    c.projects.forEach((project, i) => {
      for (const s of project) {
        const k = thingKey(s);
        if (!held.has(k))
          ctx.addIssue({
            code: 'custom',
            path: ['projects', i],
            message: `${k} is not in records`
          });
        const before = where.get(k);
        if (before !== undefined && before !== i)
          ctx.addIssue({
            code: 'custom',
            path: ['projects', i],
            message: `${k} is in two projects (${before} and ${i})`
          });
        where.set(k, i);
      }
    });
    c.relations.forEach((r, i) => {
      for (const s of [r.a, r.b])
        if (!held.has(thingKey(s)))
          ctx.addIssue({
            code: 'custom',
            path: ['relations', i],
            message: `${thingKey(s)} is not in records`
          });
    });
    if (c.status === 'holds' && c.relations.length === 0)
      ctx.addIssue({
        code: 'custom',
        path: ['relations'],
        message: 'a case that holds needs a relation'
      });
    if (c.status === 'open' && !c.note)
      ctx.addIssue({
        code: 'custom',
        path: ['note'],
        message: 'an open case says in its note what is missing'
      });
  });

/** Every case in reference/worked/*.json, sorted by id; none when the folder is absent. */
export function readWorked(repoRoot: string): WorkedCase[] {
  const dir = join(repoRoot, WORKED_DIR);
  if (!existsSync(dir)) return [];
  const out: WorkedCase[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.json')) continue;
    const rel = `${WORKED_DIR}/${name}`;
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch (e) {
      throw new CannotRun(`${rel}: not JSON (${(e as Error).message})`);
    }
    const parsed = workedSchema.safeParse(json);
    if (!parsed.success) {
      const problems = parsed.error.issues
        .map((i) => `${i.path.join('.') || '(file)'}: ${i.message}`)
        .join('; ');
      throw new CannotRun(`${rel}: ${problems}`);
    }
    out.push(parsed.data);
  }
  const ids = new Set<string>();
  for (const c of out) {
    if (ids.has(c.id)) throw new CannotRun(`${WORKED_DIR}: the id ${c.id} is used twice`);
    ids.add(c.id);
  }
  return out.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

/** One known pair per relation a case states, expecting that relation. */
export function workedPairs(cases: WorkedCase[]): KnownPair[] {
  return cases.flatMap((c) =>
    c.relations.map((r): KnownPair => ({
      set: 'worked',
      label: r.relation,
      a: thingKey(r.a),
      b: thingKey(r.b),
      expect: [r.relation]
    }))
  );
}
