import { createHash } from 'node:crypto';
import { canonicalJson } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import type { Questions } from './questions';
import type { Stated } from './stated';
import {
  homesOf,
  type DayOf,
  type Fig,
  type Index,
  type Statement,
  type Thing,
  type ThingKind
} from './things';

export interface Brief {
  id: string;
  kind: ThingKind;
  tie: 'parent' | 'child' | 'names' | 'named-by';
  description: string | null;
  homes: number | null;
  days: DayOf[];
  /** The tied thing's sites, sorted, the first 6. */
  sites: string[];
}
export interface Side {
  id: string;
  kind: ThingKind;
  record_type: string | null;
  sources: string[];
  descriptions: string[];
  address: string | null;
  sites: string[];
  figures: Fig[];
  days: DayOf[];
  statuses: string[];
  with: Brief[];
  more: number;
}
export interface PairState {
  earlier: Side;
  later: Side;
  shared_sites: string[];
  ordered_by: 'first day' | 'id';
}
/** A statement set aside for a calibration pair. */
export interface Hide {
  permit: string;
  cases: string[];
}

/** The reader's cut of a description (things.ts DESCRIPTION_CUT). */
const DESCRIPTION_CUT = 600;
const WITH_LIMIT = 12;
const BRIEF_DESCRIPTION = 300;
const BRIEF_DAYS = 6;
const BRIEF_SITES = 6;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const touching = new WeakMap<Index, Map<string, Statement[]>>();
function statementsOf(index: Index, key: string): Statement[] {
  let map = touching.get(index);
  if (!map) {
    map = new Map();
    for (const s of index.statements) {
      if (s.from === s.to || !index.things.has(s.to)) continue;
      for (const k of [s.from, s.to]) {
        const list = map.get(k);
        if (list) list.push(s);
        else map.set(k, [s]);
      }
    }
    touching.set(index, map);
  }
  return map.get(key) ?? [];
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const idOf = (key: string): string => key.slice(key.indexOf(':') + 1);

function hider(hide: Hide | undefined): (text: string) => string {
  if (!hide) return (t) => t;
  const hidden: [string, string][] = [
    [idOf(hide.permit), '[permit]'],
    ...hide.cases.map((c): [string, string] => [idOf(c), '[case]'])
  ];
  const rules = hidden.map(([id, to]): [RegExp, string] => [new RegExp(escape(id), 'gi'), to]);
  // A description the reader cut at DESCRIPTION_CUT may end inside a hidden id: mask that start.
  const tails = hidden.map(([id, to]): [RegExp, string] => [
    new RegExp(`(?:${prefixes(id)})$`, 'i'),
    to
  ]);
  return (t) => {
    let out = rules.reduce((s, [re, to]) => s.replace(re, to), t);
    if (t.length >= DESCRIPTION_CUT) for (const [re, to] of tails) out = out.replace(re, to);
    return out;
  };
}

/** Alternation of the proper prefixes of `id` of 3 or more characters, longest first. */
function prefixes(id: string): string {
  const out: string[] = [];
  for (let n = id.length - 1; n >= 3; n--) out.push(escape(id.slice(0, n)));
  return out.length > 0 ? out.join('|') : '(?!)';
}

const firstDay = (t: Thing): string | null => {
  let best: string | null = null;
  for (const d of t.days)
    if (
      !d.year_only &&
      (d.event === 'filed' || d.event === 'created') &&
      (best === null || d.day < best)
    )
      best = d.day;
  return best;
};

function briefs(
  index: Index,
  key: string,
  other: string,
  hide: Hide | undefined,
  scrub: (t: string) => string
): { with: Brief[]; more: number } {
  const seen = new Map<string, Brief & { key: string }>();
  for (const s of statementsOf(index, key)) {
    const far = s.from === key ? s.to : s.from;
    if (far === other) continue;
    if (
      hide &&
      ((key === hide.permit && hide.cases.includes(far)) ||
        (far === hide.permit && hide.cases.includes(key)))
    )
      continue;
    const tie: Brief['tie'] =
      s.kind === 'parent'
        ? s.from === key
          ? 'parent'
          : 'child'
        : s.from === key
          ? 'names'
          : 'named-by';
    const id = `${far}\u0000${tie}`;
    if (seen.has(id)) continue;
    const t = index.things.get(far)!;
    const homes = homesOf(t);
    seen.set(id, {
      key: far,
      id: t.subject.id,
      kind: t.kind,
      tie,
      description: t.descriptions[0]
        ? scrub(t.descriptions[0].text).slice(0, BRIEF_DESCRIPTION)
        : null,
      homes: homes > 0 ? homes : null,
      days: t.days.slice(0, BRIEF_DAYS),
      sites: t.sites.slice(0, BRIEF_SITES)
    });
  }
  const rank = (b: Brief): number => (b.kind === 'Planning project' ? 0 : 1);
  const all = [...seen.values()].sort(
    (x, y) =>
      rank(x) - rank(y) ||
      homesOf(index.things.get(y.key)!) - homesOf(index.things.get(x.key)!) ||
      cmp(x.key, y.key) ||
      cmp(x.tie, y.tie)
  );
  return {
    with: all.slice(0, WITH_LIMIT).map(({ key: _key, ...brief }) => brief),
    more: Math.max(0, all.length - WITH_LIMIT)
  };
}

function sideOf(
  index: Index,
  t: Thing,
  other: string,
  hide: Hide | undefined,
  scrub: (t: string) => string
): Side {
  const w = briefs(index, t.key, other, hide, scrub);
  return {
    id: t.subject.id,
    kind: t.kind,
    record_type: t.recordType,
    sources: t.sources,
    descriptions: t.descriptions.map((d) => scrub(d.text)),
    address: t.address,
    sites: t.sites,
    figures: t.figures,
    days: t.days,
    statuses: t.statuses,
    with: w.with,
    more: w.more
  };
}

/**
 * What Jev is shown of a pair: the earlier side first, whichever order the keys came in. Ties
 * come from `index.statements` and not `s`, because `Stated.joins` loses contested statements.
 */
export function pairState(index: Index, _s: Stated, a: string, b: string, hide?: Hide): PairState {
  const ta = index.things.get(a);
  const tb = index.things.get(b);
  if (!ta || !tb) throw new CannotRun(`pairState: no such thing ${ta ? b : a}`);
  const da = firstDay(ta);
  const db = firstDay(tb);
  let first = ta;
  let second = tb;
  let ordered_by: PairState['ordered_by'] = 'first day';
  if (da !== null && db !== null && da !== db) {
    if (db < da) [first, second] = [tb, ta];
  } else if (da !== null && db === null) {
    // a has a first day, b has none: a first
  } else if (da === null && db !== null) {
    [first, second] = [tb, ta];
  } else {
    ordered_by = 'id';
    if (cmp(tb.key, ta.key) < 0) [first, second] = [tb, ta];
  }
  const scrub = hider(hide);
  const mine = new Set(first.sites);
  return {
    earlier: sideOf(index, first, second.key, hide, scrub),
    later: sideOf(index, second, first.key, hide, scrub),
    shared_sites: second.sites.filter((s) => mine.has(s)).sort(cmp),
    ordered_by
  };
}

/** sha256 hex of the state under these questions: the key a recorded judgment is filed by. */
export function stateHash(state: PairState, q: Questions): string {
  return createHash('sha256')
    .update(canonicalJson({ model: q.model, questions: q.version, state }))
    .digest('hex');
}
