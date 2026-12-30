import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import type { SpaceMembers } from './space-members';
import type { Stated } from './stated';
import { addsHomes, isDemolition, type Index, type Thing } from './things';

export const CANDIDATE_RULES_PATH = 'reference/rules/candidates.json';

export interface CandidateRules {
  version: number;
  homesFloor: number;
  preliminaryTypes: string[];
  statedHiddenSample: number;
  repeatSample: number;
}

const rulesSchema = z.strictObject({
  version: z.number().int().positive(),
  homesFloor: z.number().int().min(0),
  preliminaryTypes: z.array(z.string().min(1)),
  statedHiddenSample: z.number().int().min(0),
  repeatSample: z.number().int().min(0)
});

/** Read the committed candidate rules; any problem throws `CannotRun` naming file and field. */
export function readCandidateRules(repoRoot: string): CandidateRules {
  const path = join(repoRoot, CANDIDATE_RULES_PATH);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new CannotRun(`${CANDIDATE_RULES_PATH}: cannot read (${(e as Error).message})`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new CannotRun(`${CANDIDATE_RULES_PATH}: not JSON (${(e as Error).message})`);
  }
  const parsed = rulesSchema.safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(file)'}: ${i.message}`)
      .join('; ');
    throw new CannotRun(`${CANDIDATE_RULES_PATH}: ${problems}`);
  }
  return parsed.data;
}

export const RULE_ORDER = [
  'site/unnamed',
  'stated/contested',
  'stated/projects',
  'site/groups',
  'site/unattached',
  'site/demolition',
  'site/space',
  'site/space-held'
] as const;
export type RuleId = (typeof RULE_ORDER)[number];

export interface Pair {
  a: string;
  b: string;
  rules: RuleId[];
}
export interface OverLimit {
  where: 'site' | 'stated-group';
  id: string;
  pairs: number;
  things: string[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const smallest = (keys: string[]): string => keys.reduce((m, k) => (k < m ? k : m));

/** The one thing that stands for a joined group. */
export function principal(members: string[], index: Index): string {
  const of = (keep: (t: Thing) => boolean): string[] =>
    members.filter((k) => {
      const t = index.things.get(k);
      return t !== undefined && keep(t);
    });
  const projects = of((t) => t.kind === 'Planning project');
  if (projects.length > 0) return smallest(projects);
  const built = of((t) => t.kind === 'new-building permit');
  if (built.length > 0) return smallest(built);
  return smallest(members);
}

interface Group {
  members: string[];
  hasCase: boolean;
  hasProject: boolean;
  /** Holds a new-building permit or a case that adds homes. */
  builds: boolean;
  /** Holds a new-building permit. */
  hasNewBuilding: boolean;
  principal: string;
}

const PIPELINE = 'datasf-dev-pipeline';
const pairId = (a: string, b: string): string => `${a}\u0000${b}`;
const pairOf = (x: string, y: string): string => (x < y ? pairId(x, y) : pairId(y, x));

/**
 * The pairs the rules propose. `pairLimit`, absent in every command, sends a site or stated set
 * with more pairs than it to the list; with none, every pair is proposed. The first six rules never
 * look at a permit that `space` adds, so their pairs do not change with it; `site/space` pairs two
 * permits it lets in on one lot of today, at least one of them added, and has no limit.
 * `site/space-held` pairs two it lets in that were both held before, on one lot of today, where none
 * of the six did: what is judged of such a pair says which permits are one job, and nothing else.
 */
export function candidates(
  index: Index,
  s: Stated,
  rules: CandidateRules,
  o: { pairLimit?: number; space?: SpaceMembers } = {}
): { pairs: Pair[]; overLimit: OverLimit[] } {
  const pairLimit = o.pairLimit ?? Infinity;
  const things = index.things;
  const table = s.joined.groups();
  const memo = new Map<string, Group>();
  const group = (key: string): Group => {
    const root = s.joined.find(key);
    let g = memo.get(root);
    if (g) return g;
    const members = table.get(root)!;
    g = {
      members,
      hasCase: members.some((k) => things.get(k)!.subject.type === 'case'),
      hasProject: members.some((k) => things.get(k)!.kind === 'Planning project'),
      builds: members.some((k) => {
        const t = things.get(k)!;
        return t.kind === 'new-building permit' || (t.subject.type === 'case' && addsHomes(t));
      }),
      hasNewBuilding: members.some((k) => things.get(k)!.kind === 'new-building permit'),
      principal: principal(members, index)
    };
    memo.set(root, g);
    return g;
  };

  const named = new Set<string>();
  const hasParent = new Set<string>();
  for (const st of index.statements) {
    named.add(st.to);
    if (st.kind === 'parent' && things.has(st.to) && st.from !== st.to) hasParent.add(st.from);
  }

  const found = new Map<string, { a: string; b: string; rules: Set<RuleId> }>();
  const keep = (x: string, y: string, rule: RuleId): void => {
    if (x === y) return;
    const [a, b] = x < y ? [x, y] : [y, x];
    const id = pairId(a, b);
    let p = found.get(id);
    if (!p) found.set(id, (p = { a, b, rules: new Set() }));
    p.rules.add(rule);
  };
  const overLimit: OverLimit[] = [];

  // The two rules on the statements.
  for (const [permit, cases] of s.contested)
    for (const c of cases) keep(permit, c, 'stated/contested');
  for (const [root, members] of s.raw.groups()) {
    const projects = members.filter((k) => things.get(k)!.kind === 'Planning project');
    const n = projects.length;
    if (n < 2) continue;
    const count = (n * (n - 1)) / 2;
    if (count > pairLimit) {
      overLimit.push({ where: 'stated-group', id: root, pairs: count, things: projects });
      continue;
    }
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) keep(projects[i], projects[j], 'stated/projects');
  }

  const unnamedType = (t: Thing): boolean =>
    t.subject.type === 'permit' || t.subject.type === 'building';
  const unattachedType = (t: Thing): boolean =>
    (t.kind === 'Planning record' &&
      t.recordType !== null &&
      rules.preliminaryTypes.includes(t.recordType) &&
      !hasParent.has(t.key)) ||
    (t.sources.length === 1 && t.sources[0] === PIPELINE);

  // A side of a site-rule pair is a group (or the thing T) on the site. A group's principal only
  // stands for it and may lie off the site; the limit counts and keeps a pair by the sites that
  // generated it, not by the sites its two principals share.
  for (const [site, all] of index.bySite) {
    const keys = o.space ? all.filter((k) => !o.space!.added.has(k)) : all;
    const here = new Map<string, Set<RuleId>>();
    const add = (x: string, y: string, rule: RuleId): void => {
      if (x === y) return;
      const id = x < y ? pairId(x, y) : pairId(y, x);
      let r = here.get(id);
      if (!r) here.set(id, (r = new Set()));
      r.add(rule);
    };
    const projects = keys.filter((k) => things.get(k)!.kind === 'Planning project');
    const roots = new Map<string, Group>();
    for (const k of keys) roots.set(s.joined.find(k), group(k));

    for (const k of keys) {
      const t = things.get(k)!;
      if (unnamedType(t) && !named.has(k) && !group(k).hasCase)
        for (const p of projects)
          if (s.joined.find(p) !== s.joined.find(k)) add(k, p, 'site/unnamed');
      if (unattachedType(t) && !group(k).hasProject)
        for (const g of roots.values()) if (g.hasProject) add(k, g.principal, 'site/unattached');
    }
    // A demolition goes with each other group on the site that holds a new-building permit.
    for (const k of keys)
      if (isDemolition(things.get(k)!))
        for (const [root, g] of roots)
          if (g.hasNewBuilding && root !== s.joined.find(k)) add(k, g.principal, 'site/demolition');
    const builders = [...roots.values()].filter((g) => g.builds).map((g) => g.principal);
    for (let i = 0; i < builders.length; i++)
      for (let j = i + 1; j < builders.length; j++) add(builders[i], builders[j], 'site/groups');

    if (here.size > pairLimit) {
      const ends = new Set<string>();
      for (const id of here.keys()) for (const k of id.split('\u0000')) ends.add(k);
      overLimit.push({ where: 'site', id: site, pairs: here.size, things: [...ends].sort(cmp) });
      continue;
    }
    for (const [id, rs] of here) {
      const [a, b] = id.split('\u0000');
      for (const r of rs) keep(a, b, r);
    }
  }

  const byToday = new Set(found.keys());
  if (o.space)
    for (const all of index.bySite.values()) {
      const keys = all.filter((k) => o.space!.admitted.has(k));
      for (let i = 0; i < keys.length; i++)
        for (let j = i + 1; j < keys.length; j++)
          if (o.space.added.has(keys[i]) || o.space.added.has(keys[j]))
            keep(keys[i], keys[j], 'site/space');
          else if (!byToday.has(pairOf(keys[i], keys[j])))
            keep(keys[i], keys[j], 'site/space-held');
    }

  const pairs: Pair[] = [...found.values()]
    .sort((x, y) => cmp(x.a, y.a) || cmp(x.b, y.b))
    .map((p) => ({ a: p.a, b: p.b, rules: RULE_ORDER.filter((r) => p.rules.has(r)) }));
  overLimit.sort((x, y) => cmp(x.where, y.where) || cmp(x.id, y.id));
  return { pairs, overLimit };
}
