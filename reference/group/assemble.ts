import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem, Subject } from '../lib/claim';
import type { CandidateRules, OverLimit, Pair } from './candidates';
import type { Finding, Refused, Ruling, Search, Standing } from './findings';
import { answersOf } from './judgments';
import { decide, type Policy, type Verdict } from './policy';
import type { Relation } from './questions';
import type { SpaceMembers } from './space-members';
import type { Stated } from './stated';
import { homesOf, thingKey, type Index, type Thing } from './things';
import { UnionFind } from './union-find';

export type LinkVerdict = Verdict | 'dangling';
export type Mark = 'settled' | 'unsettled' | 'contradicted';
export type Reason =
  'unsettled' | 'contradiction' | 'not-told-apart' | 'pair-limit' | 'no-planning-project';
export interface ListPair {
  a: string;
  b: string;
  rule: string;
  verdict: LinkVerdict;
  relation: Relation | null;
  reason: string;
  judgment: string | null;
}
export interface ListEntry {
  id: string;
  reasons: Reason[];
  homes: number;
  projects: string[];
  things: string[];
  pairs: ListPair[];
  searches: string[];
  findings: string[];
}
export interface ListFile {
  /** By homes descending, then id. */
  entries: ListEntry[];
  /** Every finding that does not count. */
  findings: Standing[];
  refused: Refused[];
}
export interface GroupInput {
  index: Index;
  stated: Stated;
  pairs: Pair[];
  overLimit: OverLimit[];
  hashOf: (p: Pair) => string;
  judgments: ReadonlyMap<string, DerivedItem>;
  rulings: Ruling[];
  standings: Standing[];
  refused: Refused[];
  searches: Search[];
  /** Every finding read, whether it counts or not: the list names those about its things. */
  findings: Finding[];
  policy: Policy;
  rules: CandidateRules;
  space: SpaceMembers;
}
export interface Counts {
  things: number;
  notAsked: number;
  projects: Record<Mark, number>;
  homes: Record<Mark, number>;
  /** '<rule> <relation or -> <verdict>' */
  links: Record<string, number>;
  dangling: number;
  /** Joins through an added permit left out, as each would unite two projects held before. */
  wouldUnite: number;
  list: Record<Reason, number>;
  /**
   * The projects of added permits alone and their entries on the list, in none of the counts by
   * mark or reason above. They have no homes.
   */
  newAlone: { projects: Record<Mark, number>; list: Record<Reason, number> };
}
export interface GroupOutput {
  links: DerivedItem[];
  members: DerivedItem[];
  projects: DerivedItem[];
  list: ListFile;
  counts: Counts;
}

const MARKS: Mark[] = ['settled', 'unsettled', 'contradicted'];
const REASONS: Reason[] = [
  'unsettled',
  'contradiction',
  'not-told-apart',
  'pair-limit',
  'no-planning-project'
];
export const NOT_ASKED = 'not asked';
const noMarks = (): Record<Mark, number> =>
  Object.fromEntries(MARKS.map((m) => [m, 0])) as Record<Mark, number>;
const noReasons = (): Record<Reason, number> =>
  Object.fromEntries(REASONS.map((r) => [r, 0])) as Record<Reason, number>;
const DANGLING_REASON = 'the record named is not held';
const WOULD_UNITE = 'would unite two projects';
const JOINS_NONE = 'joins no projects';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const pairKey = (a: string, b: string): string => `${a}\u0000${b}`;

/** One link as assemble holds it: the item and what the grouping reads of it. */
interface Link {
  item: DerivedItem;
  a: string;
  b: string;
  rule: string;
  verdict: LinkVerdict;
  relation: Relation | null;
  mark: 'not-told-apart' | null;
  reason: string;
  judgment: string | null;
  /** A ruling, or a candidate's link no ruling overrules. */
  inEffect: boolean;
  /** A stated link no ruling turned down, or a link in effect whose verdict is joined. */
  joins: boolean;
  /**
   * A candidate of the rules `site/space` and `site/space-held`, or a ruling on an added permit:
   * joined last, if at all, and silent of any project held before.
   */
  ofSpace: boolean;
}

/** The sum of homesOf over its new-building permits; when that is 0, the largest among them all. */
export function projectHomes(members: Thing[]): number {
  let sum = 0;
  let most = 0;
  for (const t of members) {
    const h = homesOf(t);
    if (t.kind === 'new-building permit') sum += h;
    if (h > most) most = h;
  }
  return sum > 0 ? sum : most;
}

function subjectOfKey(index: Index, key: string): Subject {
  const t = index.things.get(key);
  if (t) return { type: t.subject.type, id: t.subject.id };
  const at = key.indexOf(':');
  return { type: key.slice(0, at) as Subject['type'], id: key.slice(at + 1) };
}

/**
 * Joins the links `ofSpace` that join, the rulings first, each kind in its order, each but one that
 * would bring together two sets that both hold a thing held before: that one joins nothing and says
 * why. Returns how many were left out so.
 */
function joinSpace(
  uf: UnionFind,
  links: Link[],
  things: Iterable<string>,
  added: ReadonlySet<string>
): number {
  if (added.size === 0) return 0;
  const heldBefore = new Set<string>();
  for (const key of things) if (!added.has(key)) heldBefore.add(uf.find(key));
  let leftOut = 0;
  const isRuling = (l: Link): boolean => l.rule === 'ruling';
  const ordered = [...links.filter(isRuling), ...links.filter((l) => !isRuling(l))];
  for (const l of ordered) {
    if (!l.joins || !l.ofSpace) continue;
    const [a, b] = [uf.find(l.a), uf.find(l.b)];
    if (a !== b && heldBefore.has(a) && heldBefore.has(b)) {
      l.joins = false;
      l.reason = isRuling(l) ? `${l.reason}; ${WOULD_UNITE}` : WOULD_UNITE;
      l.item.values.reason = l.reason;
      leftOut++;
      continue;
    }
    uf.union(a, b);
    if (heldBefore.has(a) || heldBefore.has(b)) heldBefore.add(uf.find(a));
  }
  return leftOut;
}

const VERDICT_OF_RULING: Record<Relation, Verdict> = {
  same: 'joined',
  part: 'joined',
  resumed: 'joined',
  replaced: 'tied',
  unrelated: 'turned-down'
};

export function assemble(input: GroupInput): GroupOutput {
  const { index, policy } = input;
  const things = index.things;
  const { added } = input.space;
  const held = (key: string, what: string): Thing => {
    const t = things.get(key);
    if (!t) throw new CannotRun(`assemble: ${what} names ${key}, which is not held`);
    return t;
  };

  const rulingOf = new Map<string, Ruling>();
  for (const r of [...input.rulings].sort((x, y) => cmp(x.finding, y.finding))) {
    const [a, b] = r.a < r.b ? [r.a, r.b] : [r.b, r.a];
    held(a, `finding ${r.finding}`);
    held(b, `finding ${r.finding}`);
    if (!rulingOf.has(pairKey(a, b))) rulingOf.set(pairKey(a, b), { ...r, a, b });
  }

  const links: Link[] = [];
  const add = (o: {
    a: string;
    b: string;
    rule: string;
    version: number;
    verdict: LinkVerdict;
    relation: Relation | null;
    mark?: 'not-told-apart' | null;
    reason: string;
    candidates?: string;
    overruledBy?: string;
    from: string[];
    judgment?: string | null;
    inEffect: boolean;
    joins: boolean;
    ofSpace?: boolean;
  }): void => {
    const values: Record<string, string> = { verdict: o.verdict, reason: o.reason };
    if (o.relation !== null) values.relation = o.relation;
    if (o.mark) values.mark = o.mark;
    if (o.candidates) values.candidates = o.candidates;
    if (o.overruledBy) values.overruledBy = o.overruledBy;
    links.push({
      item: {
        id: `link#${o.a}|${o.b}#${o.rule}`,
        origin: 'derived',
        about: subjectOfKey(index, o.a),
        event: 'link',
        when: null,
        rawWhen: null,
        implausible: null,
        figures: {},
        values,
        link: subjectOfKey(index, o.b),
        rule: { id: o.rule, version: o.version },
        from: o.from
      },
      a: o.a,
      b: o.b,
      rule: o.rule,
      verdict: o.verdict,
      relation: o.relation,
      mark: o.mark ?? null,
      reason: o.reason,
      judgment: o.judgment ?? null,
      inEffect: o.inEffect,
      joins: o.joins,
      ofSpace: o.ofSpace ?? false
    });
  };

  // The statements: each join, and each record named that is not held.
  const sourceOf = new Map<string, string>();
  for (const s of index.statements) sourceOf.set(s.claim, s.source);
  for (const j of input.stated.joins) {
    const sources = [...new Set(j.claims.map((c) => sourceOf.get(c) ?? 'a statement'))].sort(cmp);
    const by = `stated by ${sources.join(', ')}`;
    const r = rulingOf.get(pairKey(j.a, j.b));
    const rule = `stated/${j.kind}`;
    if (!r) {
      add({
        a: j.a,
        b: j.b,
        rule,
        version: 1,
        verdict: 'joined',
        relation: 'same',
        reason: by,
        from: [...j.claims],
        inEffect: false,
        joins: true
      });
      continue;
    }
    const finding = `finding#${r.finding}`;
    const parted = r.relation === 'unrelated' || r.relation === 'replaced';
    add({
      a: j.a,
      b: j.b,
      rule,
      version: 1,
      verdict: parted ? 'turned-down' : 'joined',
      relation: r.relation,
      reason: `${by}; finding ${r.finding}`,
      overruledBy: parted ? finding : undefined,
      from: [...j.claims, finding],
      inEffect: false,
      joins: !parted
    });
  }
  const dangling = new Map<string, { from: string; to: string; claims: Set<string> }>();
  for (const d of input.stated.dangling) {
    const k = pairKey(d.from, d.to);
    let x = dangling.get(k);
    if (!x) dangling.set(k, (x = { from: d.from, to: d.to, claims: new Set() }));
    x.claims.add(d.claim);
  }
  for (const d of dangling.values())
    add({
      a: d.from,
      b: d.to,
      rule: 'stated/dangling',
      version: 1,
      verdict: 'dangling',
      relation: null,
      reason: DANGLING_REASON,
      from: [...d.claims].sort(cmp),
      inEffect: false,
      joins: false
    });

  // The candidates, each under the policy.
  let notAsked = 0;
  const seenPairs = new Set<string>();
  for (const p of input.pairs) {
    const [a, b] = p.a < p.b ? [p.a, p.b] : [p.b, p.a];
    if (seenPairs.has(pairKey(a, b))) continue;
    seenPairs.add(pairKey(a, b));
    const ta = held(a, 'a candidate pair');
    const tb = held(b, 'a candidate pair');
    const j = input.judgments.get(input.hashOf(p)) ?? null;
    const o = decide(j ? answersOf(j) : null, policy);
    if (j === null) notAsked++;
    const r = rulingOf.get(pairKey(a, b));
    const jobOnly = p.rules.includes('site/space-held');
    add({
      a,
      b,
      rule: 'policy',
      version: policy.version,
      verdict: o.verdict,
      relation: o.relation,
      mark: o.mark,
      reason: jobOnly && o.verdict === 'joined' ? `${o.reason}; ${JOINS_NONE}` : o.reason,
      candidates: p.rules.join(','),
      overruledBy: r ? `finding#${r.finding}` : undefined,
      from: j ? [j.id] : [ta.firstClaim, tb.firstClaim],
      judgment: j?.id ?? null,
      inEffect: !r,
      joins: !r && !jobOnly && o.verdict === 'joined',
      ofSpace: jobOnly || p.rules.includes('site/space')
    });
  }

  // The rulings.
  for (const r of rulingOf.values()) {
    const verdict = VERDICT_OF_RULING[r.relation];
    add({
      a: r.a,
      b: r.b,
      rule: 'ruling',
      version: 1,
      verdict,
      relation: r.relation,
      reason: `finding ${r.finding}`,
      from: [`finding#${r.finding}`],
      inEffect: true,
      joins: verdict === 'joined',
      ofSpace: added.has(r.a) || added.has(r.b)
    });
  }
  links.sort((x, y) => cmp(x.item.id, y.item.id));

  // Projects: named by the smallest member held before, or, with none, by the smallest.
  const uf = new UnionFind();
  for (const key of things.keys()) uf.add(key);
  for (const l of links) if (l.joins && !l.ofSpace) uf.union(l.a, l.b);
  const wouldUnite = joinSpace(uf, links, things.keys(), added);
  const groups = new Map<string, string[]>();
  for (const members of uf.groups().values())
    groups.set(members.find((k) => !added.has(k)) ?? members[0], members);
  const projectOf = new Map<string, string>();
  for (const [root, members] of groups) for (const m of members) projectOf.set(m, root);
  /** Whether a link marks and lists a project: one `ofSpace` only a project of nothing held before. */
  const speaksOf = (l: Link, project: string): boolean => !l.ofSpace || added.has(project);

  const overThings = new Set(input.overLimit.flatMap((o) => o.things));
  const contradicted = new Set<string>();
  const unsettled = new Set<string>();
  /** Whether a link says that two things of one project are not of one, and speaks of that project. */
  const contradicts = (l: Link): boolean => {
    const pa = projectOf.get(l.a)!;
    const parts = l.verdict === 'turned-down' || l.verdict === 'tied';
    return l.inEffect && parts && pa === projectOf.get(l.b) && speaksOf(l, pa);
  };
  for (const l of links) {
    if (!l.inEffect) continue;
    const pa = projectOf.get(l.a)!;
    const pb = projectOf.get(l.b)!;
    if (contradicts(l)) contradicted.add(pa);
    if (l.verdict === 'unsettled' || l.mark === 'not-told-apart')
      for (const p of [pa, pb]) if (speaksOf(l, p)) unsettled.add(p);
  }
  for (const k of overThings) {
    const pk = projectOf.get(k);
    if (pk !== undefined) unsettled.add(pk);
  }
  const markOf = (project: string): Mark =>
    contradicted.has(project) ? 'contradicted' : unsettled.has(project) ? 'unsettled' : 'settled';

  // Members and projects.
  const joining = new Map<string, string[]>();
  for (const l of links) {
    if (!l.joins) continue;
    for (const k of [l.a, l.b]) {
      const list = joining.get(k);
      if (list) list.push(l.item.id);
      else joining.set(k, [l.item.id]);
    }
  }
  const members: DerivedItem[] = [];
  const projects: DerivedItem[] = [];
  const homesOfProject = new Map<string, number>();
  const counts: Counts = {
    things: things.size,
    notAsked,
    projects: noMarks(),
    homes: noMarks(),
    links: {},
    dangling: dangling.size,
    wouldUnite,
    list: noReasons(),
    newAlone: { projects: noMarks(), list: noReasons() }
  };
  for (const [root, keys] of groups) {
    const ts = keys.map((k) => things.get(k)!);
    for (const t of ts) {
      const from = [...new Set(joining.get(t.key) ?? [])].sort(cmp);
      members.push({
        id: `member#${t.key}`,
        origin: 'derived',
        about: { type: t.subject.type, id: t.subject.id },
        event: 'link',
        when: null,
        rawWhen: null,
        implausible: null,
        figures: {},
        values: {},
        link: { type: 'project', id: root },
        rule: { id: 'group/member', version: 1 },
        from: from.length > 0 ? from : [t.firstClaim]
      });
    }
    // An added permit changes no count of homes: what it states of them is the building's.
    const homes = projectHomes(ts.filter((t) => !added.has(t.key)));
    homesOfProject.set(root, homes);
    const mark = markOf(root);
    (added.has(root) ? counts.newAlone : counts).projects[mark]++;
    counts.homes[mark] += homes;
    projects.push({
      id: `project#${root}`,
      origin: 'derived',
      about: { type: 'project', id: root },
      event: 'project',
      when: null,
      rawWhen: null,
      implausible: null,
      figures: {
        members: ts.length,
        permits: ts.filter((t) => t.subject.type === 'permit').length,
        cases: ts.filter((t) => t.subject.type === 'case').length,
        buildings: ts.filter((t) => t.subject.type === 'building').length,
        homes
      },
      values: { mark },
      link: null,
      rule: { id: 'group/project', version: 1 },
      from: [`member#${root}`]
    });
  }
  members.sort((x, y) => cmp(x.id, y.id));
  projects.sort((x, y) => cmp(x.id, y.id));
  for (const l of links) {
    const k = `${l.rule} ${l.relation ?? '-'} ${l.verdict}`;
    counts.links[k] = (counts.links[k] ?? 0) + 1;
  }

  // The list: projects clustered by the open questions between them.
  const listed = (l: Link): boolean =>
    l.inEffect &&
    ((l.verdict === 'unsettled' && l.reason !== NOT_ASKED) || l.mark === 'not-told-apart');
  const clusters = new UnionFind();
  for (const root of groups.keys()) clusters.add(root);
  /** The projects a link lists: both of its two, but for a link `ofSpace` and one held before. */
  const lists = (l: Link): string[] =>
    listed(l) ? [projectOf.get(l.a)!, projectOf.get(l.b)!].filter((p) => speaksOf(l, p)) : [];
  for (const l of links) {
    const [p, other] = lists(l);
    if (other !== undefined) clusters.union(p, other);
  }
  // An over-limit site is one case: for the list only, its things' projects are clustered together.
  for (const o of input.overLimit) {
    const roots = o.things.flatMap((k) => projectOf.get(k) ?? []);
    for (const r of roots.slice(1)) clusters.union(roots[0], r);
  }
  const clusterOf = (key: string): string | undefined => {
    const pk = projectOf.get(key);
    return pk === undefined ? undefined : clusters.find(pk);
  };

  const hasPlanning = (keys: string[]): boolean =>
    keys.some((k) => {
      const t = things.get(k)!;
      if (t.kind === 'Planning project') return true;
      return t.sites.some((s) =>
        (index.bySite.get(s) ?? []).some((o) => things.get(o)?.kind === 'Planning project')
      );
    });
  const bigPermit = (keys: string[]): boolean =>
    keys.some((k) => {
      const t = things.get(k)!;
      return t.subject.type === 'permit' && !added.has(k) && homesOf(t) >= input.rules.homesFloor;
    });

  const reasonsOf = new Map<string, Set<Reason>>();
  const give = (cluster: string, r: Reason): void => {
    let set = reasonsOf.get(cluster);
    if (!set) reasonsOf.set(cluster, (set = new Set()));
    set.add(r);
  };
  for (const l of links)
    for (const p of lists(l)) {
      const c = clusters.find(p);
      if (l.verdict === 'unsettled') give(c, 'unsettled');
      if (l.mark === 'not-told-apart') give(c, 'not-told-apart');
    }
  for (const [root, keys] of groups) {
    const c = clusters.find(root);
    if (contradicted.has(root)) give(c, 'contradiction');
    if (keys.some((k) => overThings.has(k))) give(c, 'pair-limit');
    if (bigPermit(keys) && !hasPlanning(keys)) give(c, 'no-planning-project');
  }

  const pairsOf = new Map<string, ListPair[]>();
  for (const l of links) {
    if (!reasonsOf.size) break;
    if (l.rule.startsWith('stated/') && l.joins) continue;
    if (!things.has(l.a) || !things.has(l.b)) continue;
    const listedBy = lists(l);
    // A case is shown such a link only where the link puts it on the list.
    if (l.ofSpace && listedBy.length === 0 && !contradicts(l)) continue;
    const c = listedBy.length === 1 ? clusters.find(listedBy[0]) : clusterOf(l.a)!;
    if ((listedBy.length !== 1 && c !== clusterOf(l.b)) || !reasonsOf.has(c)) continue;
    const list = pairsOf.get(c) ?? [];
    list.push({
      a: l.a,
      b: l.b,
      rule: l.rule,
      verdict: l.verdict,
      relation: l.relation,
      reason: l.reason,
      judgment: l.judgment
    });
    pairsOf.set(c, list);
  }
  const named = (records: Subject[]): string[] => records.map(thingKey);
  const namesOf = (entries: { id: string; records: Subject[] }[]): Map<string, string[]> => {
    const by = new Map<string, string[]>();
    for (const e of entries)
      for (const k of new Set(named(e.records))) {
        const c = clusterOf(k);
        if (c === undefined || !reasonsOf.has(c)) continue;
        const list = by.get(c) ?? [];
        if (!list.includes(e.id)) list.push(e.id);
        by.set(c, list);
      }
    return by;
  };
  const searchesOf = namesOf(input.searches);
  const findingsOf = namesOf(input.findings);

  const projectsIn = new Map<string, string[]>();
  for (const [cluster, roots] of clusters.groups()) projectsIn.set(cluster, roots);
  const entries: ListEntry[] = [];
  for (const [cluster, set] of reasonsOf) {
    const roots = projectsIn.get(cluster)!;
    const keys = roots.flatMap((r) => groups.get(r)!).sort(cmp);
    entries.push({
      id: keys.find((k) => !added.has(k)) ?? keys[0],
      reasons: REASONS.filter((r) => set.has(r)),
      homes: roots.reduce((m, r) => Math.max(m, homesOfProject.get(r)!), 0),
      projects: [...roots].sort(cmp),
      things: keys,
      pairs: (pairsOf.get(cluster) ?? []).sort(
        (x, y) => cmp(x.a, y.a) || cmp(x.b, y.b) || cmp(x.rule, y.rule)
      ),
      searches: (searchesOf.get(cluster) ?? []).sort(cmp),
      findings: (findingsOf.get(cluster) ?? []).sort(cmp)
    });
    // Its projects are all of added permits alone, or none is: no question of the list ties the two.
    for (const r of set) (added.has(roots[0]) ? counts.newAlone : counts).list[r]++;
  }
  entries.sort((x, y) => y.homes - x.homes || cmp(x.id, y.id));

  const list: ListFile = {
    entries,
    findings: input.standings
      .filter((s) => s.status !== 'counts')
      .sort((x, y) => cmp(x.finding, y.finding)),
    refused: [...input.refused].sort(
      (x, y) => cmp(x.file, y.file) || cmp(x.id ?? '', y.id ?? '') || cmp(x.why, y.why)
    )
  };
  return { links: links.map((l) => l.item), members, projects, list, counts };
}
