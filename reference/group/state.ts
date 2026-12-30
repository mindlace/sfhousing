import { createHash } from 'node:crypto';
import { canonicalJson } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import type { Questions } from './questions';
import type { Stated } from './stated';
import {
  homesOf,
  namesHeld,
  type DayOf,
  type Fact,
  type Fig,
  type Index,
  type Statement,
  type Text,
  type Thing,
  type ThingKind
} from './things';

/** What any record is shown as: everything the index holds of it, whole. */
export interface RecordView {
  id: string;
  kind: ThingKind;
  record_type: string | null;
  sources: string[];
  descriptions: Text[];
  addresses: string[];
  lots: string[];
  sites: string[];
  figures: Fig[];
  facts: Fact[];
  days: DayOf[];
  statuses: string[];
}
export interface Tied extends RecordView {
  tie: 'parent' | 'child' | 'names' | 'named-by';
}
/** A side of a pair: its record and every record a source ties to it. */
export interface Side extends RecordView {
  with: Tied[];
}
/** A statement between the pair's own two records: `record` names `names`. Subject ids. */
export interface StatedTie {
  record: string;
  names: string;
  field: string;
  source: string;
}
export interface PairState {
  earlier: Side;
  later: Side;
  stated_tie: { stated: boolean; ties: StatedTie[] };
  shared_sites: string[];
  ordered_by: 'first day' | 'id';
}
/** A statement set aside for a calibration pair. */
export interface Hide {
  permit: string;
  cases: string[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const touching = new WeakMap<Index, Map<string, Statement[]>>();
function statementsOf(index: Index, key: string): Statement[] {
  let map = touching.get(index);
  if (!map) {
    map = new Map();
    for (const s of index.statements) {
      if (s.from === s.to || !namesHeld(index, s)) continue;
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

/** What may stand between two characters of a written id: up to three separators. */
const SEP = '[\\s\\-./#:_,]{0,3}';

/**
 * A hidden id in any case and spelling: its letters and digits with up to three of
 * `space - . / # : _ ,` between any two, never inside a longer run of digits (or of letters,
 * where the id starts or ends with a letter).
 */
function spellings(id: string): RegExp | null {
  const chars = [...id].filter((c) => /[0-9a-z]/i.test(c));
  if (chars.length === 0) return null;
  const run = (c: string): string => (/[0-9]/.test(c) ? '0-9' : 'a-z');
  const body = chars.map(escape).join(SEP);
  return new RegExp(`(?<![${run(chars[0])}])${body}(?![${run(chars[chars.length - 1])}])`, 'gi');
}

/** Masks hide.permit as '[permit]' and each of hide.cases as '[case]', however written. */
export function hider(hide: Hide | undefined): (text: string) => string {
  if (!hide) return (t) => t;
  const rules: [RegExp, string][] = [];
  for (const [key, to] of [[hide.permit, '[permit]'], ...hide.cases.map((c) => [c, '[case]'])]) {
    const re = spellings(idOf(key));
    if (re) rules.push([re, to]);
  }
  return (t) => rules.reduce((s, [re, to]) => s.replace(re, to), t);
}

/** Every string in v, keys left alone, through f, except where keep(path) holds. */
export function mapStrings<T>(
  v: T,
  f: (s: string) => string,
  keep: (path: string[]) => boolean
): T {
  const walk = (x: unknown, path: string[]): unknown => {
    if (typeof x === 'string') return keep(path) ? x : f(x);
    if (Array.isArray(x)) return x.map((y, i) => walk(y, [...path, String(i)]));
    if (x !== null && typeof x === 'object')
      return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y, [...path, k])]));
    return x;
  };
  return walk(v, []) as T;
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

/** What any record is shown as: a side, a tied record, a record of a finding. */
export function recordView(t: Thing): RecordView {
  return {
    id: t.subject.id,
    kind: t.kind,
    record_type: t.recordType,
    sources: t.sources,
    descriptions: t.descriptions,
    addresses: t.addresses,
    lots: t.lots,
    sites: t.sites,
    figures: t.figures,
    facts: t.facts,
    days: t.days,
    statuses: t.statuses
  };
}

/** Whether the statement between x and y is the one a calibration pair sets aside. */
const hidden = (hide: Hide | undefined, x: string, y: string): boolean =>
  !!hide &&
  ((x === hide.permit && hide.cases.includes(y)) || (y === hide.permit && hide.cases.includes(x)));

/** Every record a source ties to `key`, but `other`: Planning projects first, then by homes. */
function tiesOf(index: Index, key: string, other: string, hide: Hide | undefined): Tied[] {
  const seen = new Map<string, { key: string; tied: Tied }>();
  for (const s of statementsOf(index, key)) {
    const far = s.from === key ? s.to : s.from;
    if (far === other || hidden(hide, key, far)) continue;
    const tie: Tied['tie'] =
      s.kind === 'parent'
        ? s.from === key
          ? 'parent'
          : 'child'
        : s.from === key
          ? 'names'
          : 'named-by';
    const id = `${far}\u0000${tie}`;
    if (seen.has(id)) continue;
    seen.set(id, { key: far, tied: { ...recordView(index.things.get(far)!), tie } });
  }
  const rank = (t: Tied): number => (t.kind === 'Planning project' ? 0 : 1);
  return [...seen.values()]
    .sort(
      (x, y) =>
        rank(x.tied) - rank(y.tied) ||
        homesOf(index.things.get(y.key)!) - homesOf(index.things.get(x.key)!) ||
        cmp(x.key, y.key) ||
        cmp(x.tied.tie, y.tied.tie)
    )
    .map((x) => x.tied);
}

/** The statements between the pair's own two records, one per record, names, field, source. */
function statedTie(index: Index, a: string, b: string, hide: Hide | undefined) {
  const seen = new Map<string, StatedTie>();
  for (const s of statementsOf(index, a)) {
    if ((s.from === a ? s.to : s.from) !== b || hidden(hide, s.from, s.to)) continue;
    const t: StatedTie = {
      record: index.things.get(s.from)!.subject.id,
      names: index.things.get(s.to)!.subject.id,
      field: s.field,
      source: s.source
    };
    seen.set([t.record, t.names, t.field, t.source].join('\u0000'), t);
  }
  const ties = [...seen.values()].sort(
    (x, y) =>
      cmp(x.record, y.record) ||
      cmp(x.names, y.names) ||
      cmp(x.field, y.field) ||
      cmp(x.source, y.source)
  );
  return { stated: ties.length > 0, ties };
}

/**
 * What Jev is shown of a pair: the earlier side first, whichever order the keys came in. Ties
 * come from `index.statements` and not `s`, because `Stated.joins` loses contested statements.
 * With a hide, no statement between `hide.permit` and one of `hide.cases` is shown, and every
 * string but each side's own `id` goes through `hider(hide)`.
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
  const mine = new Set(first.sites);
  const state: PairState = {
    earlier: { ...recordView(first), with: tiesOf(index, first.key, second.key, hide) },
    later: { ...recordView(second), with: tiesOf(index, second.key, first.key, hide) },
    stated_tie: statedTie(index, first.key, second.key, hide),
    shared_sites: second.sites.filter((s) => mine.has(s)).sort(cmp),
    ordered_by
  };
  if (!hide) return state;
  return mapStrings(state, hider(hide), (p) => p.length === 2 && p[1] === 'id');
}

/** sha256 hex of the state under these questions: the key a recorded judgment is filed by. */
export function stateHash(state: PairState, q: Questions): string {
  return createHash('sha256')
    .update(canonicalJson({ model: q.model, questions: q.version, state }))
    .digest('hex');
}
