import { join } from 'node:path';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem } from '../lib/claim';
import { SPACE_SOURCES } from '../lib/evidence';
import { readBuckets, readJson, type FileEntry } from '../lib/store';
import { USES } from '../lib/uses';
import type { AreaNumber } from './area-words';
import type { HeldClaim, ThingClaims } from './gather';
import { OFFICE_EVENTS } from './kinds';
import type { LotOf } from './lot-hows';
import { matches, OFFICE_FIGURE, type FloorAreaRow, type HistoryRules } from './rules';
import { SPACE_QUESTIONS, type HandReadSpace, type SpaceAsks } from './space';
import type { SpaceOverlay } from './space-items';
import { GARAGE_ONLY, SPACE_VALUE, STORIES_ADDED } from './space-values';
import type { ThingSummary } from './summary';
import { WHY, type Unexplained } from './unexplained';

/**
 * The trace of floor area and use. It walks the claims, the answers and the readers, says what each
 * thing must hold, and compares; what was not laid over the history is named as well as what was
 * laid wrong. It shares no function with `space-items.ts`, and reads each number again itself.
 */

const RULE_PREFIX = 'history/floor-area/';
/** Whether a figure item follows the floor area table, and so is traced here. */
export const ofFloorArea = (item: DerivedItem): boolean => item.rule.id.startsWith(RULE_PREFIX);

/**
 * The side and use an area figure's name gives, read here by a pattern; null for another name.
 * Converted floor has two names, by its use after the work (`Converted`) and before it
 * (`ConvertedFrom`), and a size under one never stands for the other.
 */
function areaNamed(name: string): { side: string; use: string } | null {
  const m = /^floorArea(Before|After|Added|Removed|Converted|ConvertedFrom):([a-z]+)$/.exec(name);
  return m && { side: m[1] === 'ConvertedFrom' ? 'converted-from' : m[1].toLowerCase(), use: m[2] };
}
const isWhole = (side: string | undefined): boolean => side === 'before' || side === 'after';
const readsWords = (row: FloorAreaRow): boolean => row.speaks.some((s) => 'words' in s);

const millionths = (n: number): number => Math.round(n * 1e6);
const passes = (chance: number, bar: number | null): boolean =>
  bar !== null && millionths(chance) >= millionths(bar);
const SIDE_OF_MEANING: Record<string, string> = { whole_before: 'before', whole_after: 'after' };

/** One entry of a figure's `claimed` list. */
interface Entry {
  claim: string;
  answer?: string;
  value: number;
}
function entriesOf(item: DerivedItem): Entry[] {
  try {
    const list = JSON.parse(item.values.claimed) as Entry[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** A number as it was asked of: where it stands and its words, and not what they were read as. */
export type AskedNumber = Omit<AreaNumber, 'squareFeet' | 'source'>;

/** The square feet a quoted text says, read from its digits, commas and scale; null for none. */
export function squareFeetIn(text: string): number | null {
  const m = /^([\d,]+)(?:\.(\d+))?(?:\s?(million|thousand|k|mil(?![a-z])|m(?![a-z])))?/i.exec(
    text.trim()
  );
  if (!m) return null;
  const [, digits, decimals = '', scale] = m;
  let whole = digits.replaceAll(',', '');
  let rest = decimals;
  // No description gives a size to three places: a point there groups the thousands.
  let shift = scale
    ? /^[tk]/i.test(scale)
      ? 3
      : 6
    : rest.length === 3 && whole.length < 4
      ? 3
      : 0;
  for (; shift > 0; shift--) {
    whole += rest[0] ?? '0';
    rest = rest.slice(1);
  }
  return Number(rest === '' ? whole : `${whole}.${rest}`);
}

interface Known {
  t: ThingClaims;
  claims: Map<string, HeldClaim>;
  numbers: Map<string, AskedNumber>;
  words: Map<string, DerivedItem>;
}

/** What an answer about a number says under the bars: its side and use; null where it is not kept. */
function said(answer: DerivedItem, rules: HistoryRules): { side: string; use: string } | null {
  const { keptBar, useBar } = rules.areaWords;
  const { counts, side, use } = answer.figures;
  if (!passes(counts * side, keptBar)) return null;
  return {
    side: SIDE_OF_MEANING[answer.values.side] ?? answer.values.side,
    use: passes(use, useBar) ? answer.values.use : 'unknown'
  };
}

/** The square feet a claim gives under a name: none in a row of nothing but 0, none below zero. */
function givenAs(c: HeldClaim, name: string): number | null {
  const areas = Object.entries(c.figures).filter(([n]) => areaNamed(n) !== null);
  if (areas.every(([, v]) => v === 0)) return null;
  const value = c.figures[name];
  return value === undefined || value < 0 ? null : value;
}

/** A size the words state, by an answer that counts. */
interface Stated {
  side: string;
  use: string;
  entry: Entry;
}
/**
 * The sizes a thing's words state under its answers, in the order asked. A place quoted in the
 * same words is one place. Of the descriptions that state one size, the one that states it most
 * says how often it counts; a whole building's counts once.
 */
function statedIn(k: Known, rules: HistoryRules): Stated[] {
  const answers = new Map([...k.words.values()].map((a) => [a.values.number, a]));
  const places = new Set<string>();
  const all: Stated[] = [];
  for (const [index, n] of k.numbers) {
    const answer = answers.get(index);
    const says = answer && said(answer, rules);
    const value = squareFeetIn(n.text);
    if (!says || value === null) continue;
    if (n.words !== undefined) {
      const place = `${n.claim} ${n.words.toLowerCase()}`;
      if (places.has(place)) continue;
      places.add(place);
    }
    all.push({ ...says, entry: { claim: n.claim, answer: answer.id, value } });
  }
  return all.filter((s) => {
    const alike = all.filter(
      (x) => x.side === s.side && x.use === s.use && x.entry.value === s.entry.value
    );
    const times = (claim: string): number => alike.filter((x) => x.entry.claim === claim).length;
    const most = Math.max(...alike.map((x) => times(x.entry.claim)));
    const from = alike.find((x) => times(x.entry.claim) === most)!.entry.claim;
    if (s.entry.claim !== from) return false;
    return !isWhole(s.side) || s === alike.find((x) => x.entry.claim === from);
  });
}

/** A figure as the comparison reads it: its row, its name, and its claims and answers in order. */
const figureText = (rule: string, figure: string, entries: Entry[]): string =>
  `${rule} ${figure} ${JSON.stringify(entries.map((e) => [e.claim, e.answer ?? null, e.value]))}`;
const ruleOf = (r: FloorAreaRow): string =>
  `${RULE_PREFIX}${r.kind}/${r.event}/${r.side ?? r.figure}`;

/**
 * The figures of floor area and office space one thing must have, from its kind's `rows`. A whole
 * size has every source in one figure, in the order of the row's speakers. Of work each statement
 * is a figure; a list's size takes the first statement of the same value to it, or, in a row that
 * reads the words too, a lone one. Each office entry is a figure.
 */
function figuresWanted(k: Known, rows: FloorAreaRow[], rules: HistoryRules): string[] {
  const out: string[] = [];
  const stated = k.words.size === 0 ? [] : statedIn(k, rules);
  const taken = new Set<Stated>();
  const given = (row: FloorAreaRow, speaker: FloorAreaRow['speaks'][number]) =>
    'words' in speaker
      ? []
      : k.t.claims
          .filter((c) => matches(speaker, c))
          .flatMap((c) =>
            Object.keys(c.figures).flatMap((figure) => {
              if (row.side === undefined)
                return figure === row.figure
                  ? [{ figure, entry: { claim: c.id, value: c.figures[figure] } }]
                  : [];
              const value = c.implausible ? null : givenAs(c, figure);
              return areaNamed(figure)?.side === row.side && value !== null
                ? [{ figure, entry: { claim: c.id, value } }]
                : [];
            })
          );
  const nameOf = (s: Stated): string =>
    `floorArea${s.side[0].toUpperCase()}${s.side.slice(1)}:${s.use}`;

  for (const row of rows) {
    if (row.side === undefined) {
      for (const speaker of row.speaks)
        for (const { figure, entry } of given(row, speaker))
          out.push(figureText(ruleOf(row), figure, [entry]));
      continue;
    }
    const of = stated.filter((s) => s.side === row.side);
    const byName = new Map<string, Entry[]>();
    for (const speaker of row.speaks)
      for (const { figure, entry } of 'words' in speaker
        ? isWhole(row.side)
          ? of.map((s) => ({ figure: nameOf(s), entry: s.entry }))
          : []
        : given(row, speaker))
        byName.set(figure, [...(byName.get(figure) ?? []), entry]);
    for (const [figure, entries] of byName) {
      if (!isWhole(row.side)) {
        const left = of.filter((s) => nameOf(s) === figure && !taken.has(s));
        const equal = left.find((s) => entries.some((e) => e.value === s.entry.value));
        const partner = equal ?? (readsWords(row) && left.length === 1 ? left[0] : undefined);
        if (partner) {
          taken.add(partner);
          entries.push(partner.entry);
        }
      }
      out.push(figureText(ruleOf(row), figure, entries));
    }
  }
  for (const row of rows)
    if (row.side !== undefined && !isWhole(row.side) && readsWords(row))
      for (const s of stated)
        if (s.side === row.side && !taken.has(s))
          out.push(figureText(ruleOf(row), nameOf(s), [s.entry]));
  return out;
}

/** What a space alteration's events, claims and lot links say of its state and its lots. */
function stateWanted(
  s: ThingSummary,
  t: ThingClaims,
  rules: HistoryRules,
  lots: ReadonlyMap<string, LotOf>
): Record<string, string | undefined> {
  const named = new Set(s.events.map((e) => e.values.event));
  const ending = rules.events.rows.find(
    (r) => r.kind === 'space-alteration' && r.event === 'ended'
  );
  // A status with no day has no event, and still says how the permit ended.
  const undated = (c: HeldClaim): boolean =>
    c.when === null &&
    c.implausible === null &&
    ending!.speaks.some(
      (m) => m.source === c.source && m.values?.status?.includes(c.values.status ?? '')
    );
  const endedHow = named.has('ended')
    ? s.events.find((e) => e.values.event === 'ended')!.values.how
    : t.claims.find(undated)?.values.status;
  const delivered = ['certificate', 'first-certificate', 'final-certificate', 'permit-completed'];
  const against =
    endedHow === undefined
      ? undefined
      : rules.contradictions.rows.find(
          (r) => r.endings.includes(endedHow) && r.against.some((name) => named.has(name))
        );
  const links = new Set(
    t.claims.flatMap((c) => (c.event === 'link' && c.link?.type === 'lot' ? [c.link.id] : []))
  );
  const today = [...links].filter((id) => lots.get(id)?.how !== 'unmatched');
  const unmatched = [...links].filter((id) => lots.get(id)?.how === 'unmatched');
  return {
    state:
      against?.wins ??
      (endedHow !== undefined
        ? 'ended'
        : delivered.some((name) => named.has(name))
          ? 'delivered'
          : 'open'),
    endedHow,
    contradicted: against?.id,
    lots: [...new Set(today.map((id) => lots.get(id)?.current))].sort().join(','),
    unmatchedLots: unmatched.length > 0 ? unmatched.sort().join(',') : undefined
  };
}

/**
 * The most stories a row of the form adds. The extract's row gives those before; those after are on
 * the desk's row of the same line, or, for a permit another source holds, on that source's rows.
 * A row with 0 before does not say how many there are.
 */
function storiesAdded(claims: HeldClaim[]): number {
  const line = (id: string): string => id.replace(/:[^:]*$/, '');
  const after = claims.filter((c) => c.field === 'status_date' && c.figures.stories !== undefined);
  let most = 0;
  for (const use of claims) {
    const before = use.figures.existingStories;
    if (use.field !== 'proposed_use' || !before) continue;
    const own = claims.some((c) => c.field === 'status_date' && line(c.id) === line(use.id));
    for (const c of after)
      if (!own || line(c.id) === line(use.id)) most = Math.max(most, c.figures.stories - before);
  }
  return most;
}

const VALUE_NAMES = new Set([
  'usesBefore',
  'usesAfter',
  STORIES_ADDED,
  ...Object.values(SPACE_VALUE).flatMap((name) => [
    name,
    `${name}Chance`,
    `${name}By`,
    `${name}Why`
  ])
]);
const UNUSED = 'unused.';
const SIDES_ASKED: Record<SpaceAsks, ('before' | 'after')[]> = {
  change: ['before', 'after'],
  building: ['after'],
  demolition: ['before']
};

/** Whether two values are the same all through, whatever the order of their names. */
function isSame(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const names = Object.keys(x);
  if (names.length !== Object.keys(y).length) return false;
  for (const name of names) if (!(name in y) || !isSame(x[name], y[name])) return false;
  return true;
}
/** An item without the values `leaveOut` names. */
const lessValues = (item: DerivedItem, leaveOut: (name: string) => boolean): DerivedItem => ({
  ...item,
  values: Object.fromEntries(Object.entries(item.values).filter(([name]) => !leaveOut(name)))
});

export function traceSpace(o: {
  items: SpaceOverlay;
  /** Every thing's claims, the space sources' among them. */
  claims: ReadonlyMap<string, ThingClaims>;
  /** What was asked: by permit, the form of its questions; by thing, its numbers. */
  asked: {
    space: ReadonlyMap<string, SpaceAsks>;
    words: ReadonlyMap<string, readonly AskedNumber[]>;
  };
  /** By thing: the stored answer to its request, and to its numbers' request. */
  answers: { space: Map<string, DerivedItem>; words: Map<string, DerivedItem[]> };
  rules: HistoryRules;
  lots: ReadonlyMap<string, LotOf>;
  /** The history's things before the overlay, in items of their own, and with it laid on. */
  before: ReadonlyMap<string, ThingSummary>;
  things: ReadonlyMap<string, ThingSummary>;
  hand?: HandReadSpace[];
}): Unexplained[] {
  const { items, claims, asked, answers, rules } = o;
  const out: Unexplained[] = [];
  const hand = new Map((o.hand ?? []).map((h) => [h.thing, h]));
  const keyOf = (i: DerivedItem): string => `${i.about.type}:${i.about.id}`;
  const known = new Map<string, Known>();
  const knownOf = (key: string): Known | null => {
    const t = claims.get(key);
    if (!t) return null;
    let k = known.get(key);
    if (!k) {
      k = {
        t,
        claims: new Map(t.claims.map((c) => [c.id, c])),
        numbers: new Map((asked.words.get(key) ?? []).map((n) => [String(n.index), n])),
        words: new Map((answers.words.get(key) ?? []).map((w) => [w.id, w]))
      };
      known.set(key, k);
    }
    return k;
  };

  const { bars, unsureFrom, useBar } = rules.space;
  const unsureOf = new Map(items.unsure.map((i) => [keyOf(i), i]));
  if (unsureOf.size !== items.unsure.length)
    out.push({ thing: 'unsure', item: null, claim: null, why: WHY.spaceUnsureDiffers });
  for (const key of new Set([...claims.keys(), ...o.before.keys(), ...o.things.keys()])) {
    const was = o.before.get(key);
    const now = o.things.get(key);
    const asks = asked.space.get(key);
    const answer = asks && answers.space.get(key);
    const read = asks && hand.get(key);
    const fault = (claim: string | null, why: string): void => {
      out.push({ thing: key, item: now?.thing.id ?? null, claim, why });
    };

    // What the answers and the readers say of the permit.
    const judged = new Map<string, { value: string; chance?: number; by: string; why?: string }>();
    if (asks === 'change')
      for (const q of SPACE_QUESTIONS) {
        const chance = answer?.figures[q];
        if (read && read[q] !== 'unsure')
          judged.set(q, { value: read[q], chance, by: 'hand-read' });
        else if (chance !== undefined && bars[q] !== null && unsureFrom[q] !== null)
          judged.set(q, {
            value: passes(chance, bars[q])
              ? 'yes'
              : passes(chance, unsureFrom[q])
                ? 'unsure'
                : 'no',
            chance,
            by: 'bar'
          });
      }
    const usesWanted = (side: 'before' | 'after'): string[] => {
      const byReader: readonly string[] | null | undefined =
        read?.[side === 'before' ? 'usesBefore' : 'usesAfter'];
      return USES.filter((use) =>
        byReader
          ? byReader.includes(use)
          : answer !== undefined && passes(answer.figures[`${side}_${use}`], useBar)
      );
    };
    // Homes made from a garage are a change of use, or perhaps one, only where a use goes that is
    // neither housing nor industrial, as which a home's storage is answered.
    const change = judged.get('changes_use');
    if (
      useBar !== null &&
      judged.get('homes_from_garage')?.value === 'yes' &&
      (change?.value === 'yes' || change?.value === 'unsure') &&
      change.by !== 'hand-read'
    ) {
      const stays = new Set(['housing', 'industrial', ...usesWanted('after')]);
      if (usesWanted('before').every((use) => stays.has(use)))
        judged.set('changes_use', { ...change, value: 'no', by: 'rule', why: GARAGE_ONLY });
    }
    const isAdmitted = [...judged.values()].some((j) => j.value === 'yes');

    // What the thing must be: of its kind before, but for an admitted permit that had none.
    const kindBefore = was?.thing.values.kind;
    const isNew = isAdmitted && (kindBefore === undefined || kindBefore === 'unresolved');
    const kind = now?.thing.values.kind;
    if (isNew && kind !== 'space-alteration') fault(null, WHY.spaceNoItem);
    if (!isNew && kind === 'space-alteration') fault(null, WHY.spaceNotAdmitted);
    const unsure = [...judged].filter(([, j]) => j.value === 'unsure');
    const left = unsureOf.get(key);
    const chances = was || isAdmitted ? [] : unsure.map(([q, j]) => [q, j.chance]);
    if (
      JSON.stringify(Object.entries(left?.figures ?? {})) !== JSON.stringify(chances) ||
      (left && (left.from.length !== 1 || left.from[0] !== answer?.id))
    )
      out.push({
        thing: key,
        item: left?.id ?? null,
        claim: null,
        why: WHY.spaceUnsureDiffers
      });
    if (!now) {
      if (was) fault(null, WHY.spaceThingChanged);
      continue;
    }
    if (!was && !isNew && kind !== 'space-alteration') fault(null, WHY.spaceNoRow);

    const { values } = now.thing;
    for (const q of SPACE_QUESTIONS) {
      const name = SPACE_VALUE[q];
      const want = judged.get(q);
      if (values[name] !== undefined && answer?.figures[q] === undefined && !want)
        fault(name, WHY.spaceNoAnswer);
      else if (
        values[name] !== want?.value ||
        values[`${name}By`] !== want?.by ||
        values[`${name}Why`] !== want?.why ||
        values[`${name}Chance`] !== (want?.chance === undefined ? undefined : String(want.chance))
      )
        fault(name, WHY.spaceJudgmentDiffers);
    }
    for (const side of ['before', 'after'] as const) {
      const name = side === 'before' ? 'usesBefore' : 'usesAfter';
      const isAsked = asks !== undefined && SIDES_ASKED[asks].includes(side);
      const text = values[name];
      const uses = text === undefined || text === '' ? [] : text.split(',');
      const byReader: readonly string[] | null | undefined = isAsked ? read?.[name] : null;
      if (text !== undefined && (!isAsked || (!answer && !byReader))) {
        fault(name, WHY.spaceNoAnswer);
        continue;
      }
      if (!isAsked) continue;
      const want = usesWanted(side);
      for (const use of uses) if (!want.includes(use)) fault(`${name} ${use}`, WHY.spaceUseRefused);
      const isGiven = want.length > 0 || (answer !== undefined && useBar !== null);
      if (want.some((use) => !uses.includes(use)) || (isGiven && text === undefined))
        fault(name, WHY.spaceUseAbsent);
    }
    const isTaller = judged.get('adds_floor_area')?.value === 'yes';
    const stories = isTaller ? storiesAdded(claims.get(key)?.claims ?? []) : 0;
    if (values[STORIES_ADDED] !== (stories > 0 ? String(stories) : undefined))
      fault(STORIES_ADDED, WHY.spaceStoriesDiffer);
    if (isNew) {
      const types = claims.get(key)?.claims.map((c) => c.values.permitType) ?? [];
      if (!types.some((x) => x === '3' || x === '8') || types.includes('6'))
        fault(null, WHY.spaceNotAdmitted);
      const t = claims.get(key);
      const want = t ? stateWanted(now, t, rules, o.lots) : {};
      if (Object.entries(want).some(([name, value]) => values[name] !== value))
        fault('state', WHY.spaceStateDiffers);
    }

    if (!was || isNew) continue;
    // A thing held before is what it was: its new values apart, and its lists of unused claims,
    // which lack those its sizes now use.
    const uses = new Set(now.figures.filter(ofFloorArea).flatMap((f) => f.from));
    const leaveOut = (name: string): boolean =>
      VALUE_NAMES.has(name) || (uses.size > 0 && name.startsWith(UNUSED));
    if (
      !isSame(now.thing, was.thing) &&
      !isSame(lessValues(now.thing, leaveOut), lessValues(was.thing, leaveOut))
    )
      fault(null, WHY.spaceThingChanged);
    const lists = (s: ThingSummary, used: ReadonlySet<string>): string =>
      Object.entries(s.thing.values)
        .filter(([name]) => name.startsWith(UNUSED))
        .map(([name, text]) => [name, (JSON.parse(text) as string[]).filter((id) => !used.has(id))])
        .filter(([, ids]) => ids.length > 0)
        .sort(([x], [y]) => (x < y ? -1 : 1))
        .join(' ');
    if (uses.size > 0 && lists(now, new Set()) !== lists(was, uses))
      fault('unused', WHY.spaceThingChanged);
    const kept = (list: DerivedItem[], old: DerivedItem[]): boolean =>
      old.every((i, n) => isSame(list[n], i));
    if (!kept(now.events, was.events) || !kept(now.figures, was.figures))
      fault(null, WHY.spaceThingChanged);
    const added = now.events.slice(was.events.length);
    if (kind !== 'planning-case') {
      for (const e of added)
        out.push({ thing: key, item: e.id, claim: null, why: WHY.spaceEventDiffers });
      continue;
    }
    out.push(...traceOfficeEvents(key, added, claims.get(key), rules));
  }

  const rowOf = new Map<string, FloorAreaRow>(rules.floorArea.rows.map((r) => [ruleOf(r), r]));
  /** By thing, its figures as the comparison reads them, each with the items that are it. */
  const made = new Map<string, Map<string, string[]>>();

  for (const item of items.figures) {
    const key = keyOf(item);
    const k = knownOf(key);
    const fault = (claim: string | null, why: string): void => {
      out.push({ thing: key, item: item.id, claim, why });
    };
    const row = rowOf.get(item.rule.id);
    const { figure, event } = item.values;
    const area = areaNamed(figure);
    const kind = o.things.get(key)?.thing.values.kind;
    if (
      !k ||
      !row ||
      row.kind !== kind ||
      (event !== row.event && event !== row.else) ||
      (row.side === undefined ? figure !== row.figure : area?.side !== row.side)
    ) {
      fault(null, WHY.spaceNoRow);
      continue;
    }
    const entries = entriesOf(item);
    const texts = made.get(key) ?? new Map<string, string[]>();
    const text = figureText(item.rule.id, figure, entries);
    made.set(key, texts.set(text, [...(texts.get(text) ?? []), item.id]));
    const heldClaims: HeldClaim[] = [];
    for (const e of entries) {
      const c = k.claims.get(e.claim);
      if (!c) {
        fault(e.claim ?? null, WHY.fromUnknown);
        continue;
      }
      heldClaims.push(c);
      if (e.answer === undefined) {
        const speaks = row.speaks.some((s) => !('words' in s) && matches(s, c));
        const value = area ? givenAs(c, figure) : (c.figures[OFFICE_FIGURE] ?? null);
        if (speaks && value === e.value) continue;
        const parking = area && c.figures[figure.replace(/:.*$/, ':parking')];
        fault(
          e.claim,
          area?.use !== 'parking' && parking === e.value
            ? WHY.spaceParkingUnderUse
            : WHY.spaceNotStated
        );
        continue;
      }
      const answer = k.words.get(e.answer);
      if (!answer) {
        fault(e.answer, WHY.spaceNoAnswer);
        continue;
      }
      const number = k.numbers.get(answer.values.number);
      const written = c.description?.toLowerCase().replace(/\s+/g, ' ');
      if (
        !number ||
        number.claim !== c.id ||
        answer.from[0] !== c.id ||
        squareFeetIn(number.text) !== e.value ||
        !written?.includes(number.text.toLowerCase().replace(/\s+/g, ' '))
      )
        fault(e.answer, WHY.spaceNotInWords);
      const says = said(answer, rules);
      if (says?.use === 'parking' && area!.use !== 'parking')
        fault(e.answer, WHY.spaceParkingUnderUse);
      else if (says?.side !== row.side || says?.use !== area!.use)
        fault(e.answer, WHY.spaceNotStated);
      // A list's size may take in an equal one of the words, which a row beside it reads.
      if (
        !rules.floorArea.rows.some((r) => r.kind === kind && r.side === row.side && readsWords(r))
      )
        fault(e.answer, WHY.spaceNoRow);
    }
    const ids = new Set(entries.flatMap((e) => (e.answer ? [e.claim, e.answer] : [e.claim])));
    const measures = [...new Set(heldClaims.map((c) => c.measure))].sort();
    const support =
      new Set(entries.map((e) => e.value)).size > 1
        ? 'conflicting'
        : measures.length > 1
          ? 'corroborated'
          : 'single';
    if (
      entries.length === 0 ||
      (!area && entries.length > 1) ||
      item.figures.value !== entries[0].value ||
      item.values.picked !== entries[0].claim ||
      item.from[0] !== entries[0].claim ||
      item.from.length !== ids.size ||
      item.from.some((id) => !ids.has(id)) ||
      item.values.support !== support ||
      item.values.measures !== measures.join(',')
    )
      fault(item.values.picked ?? null, WHY.spaceFigureDiffers);

    // The day is that of the event named, which is the row's first where the thing has it.
    const events = o.things.get(key)!.events;
    const own = events.find((e) => e.id === item.values.eventId);
    const has = (name: string | undefined): boolean => events.some((e) => e.values.event === name);
    const day = JSON.stringify(item.when);
    // A list of work done states the day of a thing that has no such event.
    const first = heldClaims[0];
    const statesDay = area !== null && first?.event === 'completed' && first.when !== null;
    const expected = own ? own.when : statesDay ? first.when : null;
    const placed = area
      ? own
        ? own.values.event === event && (event === row.event || !has(row.event))
        : item.values.eventId === undefined && !has(row.event) && (statesDay || !has(row.else))
      : own
        ? own.values.event === event && entries.every((e) => own.from.includes(e.claim))
        : item.values.eventId === undefined &&
          heldClaims.every((c) => c.when === null || c.implausible !== null);
    if (!placed || day !== JSON.stringify(expected) || (statesDay && event !== row.event))
      fault(item.values.eventId ?? null, WHY.spaceDayDiffers);
    if (!area && (item.values.period ?? '') !== (heldClaims[0]?.values.period ?? ''))
      fault(entries[0]?.claim ?? null, WHY.spaceNotStated);
  }

  // The figures a thing must have, worked out whole, against those it has.
  const rowsOf = new Map<string, FloorAreaRow[]>();
  for (const r of rules.floorArea.rows) rowsOf.set(r.kind, [...(rowsOf.get(r.kind) ?? []), r]);
  const speakers = new Set(
    rules.floorArea.rows.flatMap((r) => r.speaks.flatMap((s) => ('words' in s ? [] : [s.source])))
  );
  for (const [key, t] of claims) {
    const rows = rowsOf.get(o.things.get(key)?.thing.values.kind ?? '');
    if (!rows) continue;
    const speaks = answers.words.has(key) || t.claims.some((c) => speakers.has(c.source));
    const wanted = speaks ? figuresWanted(knownOf(key)!, rows, rules) : [];
    const left = new Map(made.get(key));
    for (const text of wanted) {
      const [id, ...others] = left.get(text) ?? [];
      if (id === undefined) {
        const name = text.slice(text.indexOf(' ') + 1);
        out.push({ thing: key, item: null, claim: name, why: WHY.spaceTimesDiffer });
      } else left.set(text, others);
    }
    for (const id of [...left.values()].flat())
      out.push({ thing: key, item: id, claim: null, why: WHY.spaceTimesDiffer });
  }
  return out;
}

/**
 * The office events of one case against the City's entries of it: each entry with a day is in one
 * event of its kind and day, whose claimed list, support, measures and from are those entries'.
 */
function traceOfficeEvents(
  thing: string,
  events: DerivedItem[],
  t: ThingClaims | undefined,
  rules: HistoryRules
): Unexplained[] {
  const out: Unexplained[] = [];
  const fault = (item: string | null, claim: string | null): void => {
    out.push({ thing, item, claim, why: WHY.spaceEventDiffers });
  };
  const entries = (t?.claims ?? []).filter((c) => c.figures[OFFICE_FIGURE] !== undefined);
  const times = new Map<string, number>();
  for (const item of events) {
    const { event, picked } = item.values;
    const row = rules.events.rows.find((r) => r.kind === 'planning-case' && r.event === event);
    const isOffice = (OFFICE_EVENTS as readonly string[]).includes(event);
    const from = item.from.map((id) =>
      entries.find((c) => c.id === id && row?.speaks.some((m) => matches(m, c)))
    );
    for (const id of item.from) times.set(`${event} ${id}`, (times.get(`${event} ${id}`) ?? 0) + 1);
    const day = JSON.stringify(item.when);
    const measures = [...new Set(from.flatMap((c) => (c ? [c.measure] : [])))].sort();
    if (
      !isOffice ||
      from.length === 0 ||
      from.some((c) => !c || c.implausible !== null || JSON.stringify(c.when) !== day) ||
      picked !== item.from[0] ||
      item.values.claimed !==
        JSON.stringify(from.map((c) => ({ claim: c?.id, ...(c?.when ?? {}) }))) ||
      item.values.measures !== measures.join(',') ||
      item.values.support !== (measures.length > 1 ? 'corroborated' : 'single') ||
      item.rule.id !== `history/events/planning-case/${event}`
    )
      fault(item.id, picked ?? null);
  }
  for (const c of entries)
    for (const row of rules.events.rows)
      if (
        row.kind === 'planning-case' &&
        (OFFICE_EVENTS as readonly string[]).includes(row.event) &&
        row.speaks.some((m) => matches(m, c)) &&
        c.when !== null &&
        c.implausible === null &&
        times.get(`${row.event} ${c.id}`) !== 1
      )
        fault(null, c.id);
  return out;
}

/**
 * A project's floor area, read again from its members. `floorAreaCase` is a member case with a
 * size of a known use, and no other such case was approved after it, or filed after it where none
 * was approved; `coversBuildings` is the project's buildings; `officeAllocated` holds each office
 * figure of its cases once. A project that holds more than space alterations takes no day from one,
 * nor from an office event, and is not ended while it holds one that was unresolved before.
 */
export function traceProjectSpace(
  item: DerivedItem,
  thing: string,
  members: ThingSummary[]
): Unexplained[] {
  const out: Unexplained[] = [];
  const fault = (claim: string, why: string): void => {
    out.push({ thing, item: item.id, claim, why });
  };
  const { floorAreaCase, coversBuildings, officeAllocated } = item.values;
  const dayOf = (s: ThingSummary, event: string): string => {
    const when = s.events.find((e) => e.values.event === event)?.when;
    return !when ? '' : 'day' in when ? when.day : `${when.year}-12-31`;
  };
  const giving = members.filter(
    (s) =>
      s.thing.values.kind === 'planning-case' &&
      s.figures.some((f) => USES.some((use) => f.values.figure.endsWith(`:${use}`)))
  );
  const own = giving.find((s) => s.thing.about.id === floorAreaCase);
  const by = giving.some((s) => dayOf(s, 'entitlement-approved') !== '')
    ? 'entitlement-approved'
    : 'application-filed';
  if (
    floorAreaCase === undefined
      ? giving.length > 0
      : !own || giving.some((s) => dayOf(s, by) > dayOf(own, by))
  )
    fault('floorAreaCase', WHY.projectAreaDiffers);
  const buildings = members.filter((s) => s.thing.values.kind === 'building').length;
  if (coversBuildings !== (floorAreaCase === undefined ? undefined : String(buildings)))
    fault('coversBuildings', WHY.projectAreaDiffers);
  const text = (e: Record<string, unknown>): string =>
    JSON.stringify([e.case, e.event, e.day, e.period, e.squareFeet]);
  const stated = members.flatMap((s) =>
    s.figures
      .filter((f) => f.values.figure === OFFICE_FIGURE)
      .map((f) =>
        text({
          case: s.thing.about.id,
          event: f.values.event,
          day: f.when && 'day' in f.when ? f.when.day : f.when ? String(f.when.year) : null,
          period: f.values.period ?? null,
          squareFeet: f.figures.value
        })
      )
  );
  const listed = (JSON.parse(officeAllocated ?? '[]') as Record<string, unknown>[]).map(text);
  if (stated.sort().join() !== listed.sort().join())
    fault('officeAllocated', WHY.projectAreaDiffers);

  const spaces = members.filter((s) => s.thing.values.kind === 'space-alteration');
  const mixed = spaces.length < members.length;
  for (const name of ['firstHeardOf', 'lastHeardOf']) {
    const from = item.values[`${name}By`];
    if (item.values[name]?.startsWith('office-') || (mixed && ofOne(spaces, from)))
      fault(name, WHY.heardNotCounted);
  }
  // Unresolved before: a claim of its own, used or not, is another source's.
  const wasUnresolved = (s: ThingSummary): boolean => {
    const ids = [s.thing, ...s.events, ...s.figures]
      .flatMap((i) => i.from)
      .filter((id) => !id.startsWith('area-words#'));
    for (const [name, text] of Object.entries(s.thing.values))
      if (name.startsWith('unused.')) ids.push(...(JSON.parse(text) as string[]));
    return ids.some((id) => SPACE_SOURCES.every((source) => !id.startsWith(`${source}#`)));
  };
  if (mixed && item.values.state === 'ended' && spaces.some(wasUnresolved))
    fault('state', WHY.heardNotCounted);
  return out;
}
const ofOne = (things: ThingSummary[], key: string | undefined): boolean =>
  things.some((s) => s.thing.id === `thing#${key}`);

/** The grouping's links between permits, as the trace reads them for the jobs. */
export interface TracedWork {
  same: Map<string, Set<string>>;
  asked: Set<string>;
}

/** Reads of each link between two permits whether anything was said, and if it is one work. */
export function tracedWork(links: Iterable<DerivedItem>): TracedWork {
  const [same, asked] = [new Map<string, Set<string>>(), new Set<string>()];
  const reach = (from: string, to: string): void => {
    const known = same.get(from);
    if (known) known.add(to);
    else same.set(from, new Set([to]));
  };
  for (const { id, values } of links) {
    // link#<key>|<key>#<rule>, the smaller key first.
    const between = /^link#(permit:[^|]+)\|(permit:[^#]+)#/.exec(id);
    if (!between) continue;
    const [, a, b] = between;
    if (values.reason === 'not asked') continue;
    asked.add(`${a} ${b}`);
    if (values.overruledBy || values.verdict !== 'joined') continue;
    if (!['same', 'resumed'].includes(values.relation)) continue;
    reach(a, b);
    reach(b, a);
  }
  return { same, asked };
}

/** `tracedWork` of the links under `<dataDir>/groups/links`. */
export function readTracedWork(dataDir: string): TracedWork {
  const dir = join(dataDir, 'groups');
  const manifest = readJson<{ files: { links: FileEntry[] } }>(join(dir, 'manifest.json'));
  if (!manifest) throw new CannotRun(`${dir}/manifest.json: missing`);
  const links = readBuckets(join(dir, 'links'), manifest.files.links);
  return tracedWork(links as Iterable<DerivedItem>);
}

/** What a permit says it changes, read from its items. */
function changeOf(s: ThingSummary) {
  const total = (side: string, by: 'any' | 'list' | 'words' = 'any'): number | null => {
    const parts = s.figures.filter(({ values }) => {
      if (!values.figure.startsWith(`floorArea${side}:`) || values.figure.endsWith(':parking'))
        return false;
      const entries = JSON.parse(values.claimed ?? '[{}]') as { answer?: string }[];
      return by === 'any' || entries.some((e) => (e.answer === undefined) === (by === 'list'));
    });
    return parts.length === 0 ? null : parts.reduce((sum, f) => sum + f.figures.value, 0);
  };
  const [before, after] = [total('Before'), total('After')];
  let feet = before !== null && after !== null ? Math.max(after - before, before - after) : 0;
  for (const side of ['Added', 'Removed', 'Converted', 'ConvertedFrom'])
    feet = Math.max(feet, total(side, 'list') ?? 0, total(side, 'words') ?? 0);
  const done = s.events.find((e) => e.values.event === 'permit-completed')?.when;
  const day = !done ? '' : 'day' in done ? done.day : String(done.year);
  return { id: s.thing.about.id, feet, stories: Number(s.thing.values[STORIES_ADDED] ?? 0), day };
}

/** The id of the permit a job is counted by, among these. */
function countsBy(changes: ReturnType<typeof changeOf>[]): string {
  type Change = (typeof changes)[number];
  const isBefore = (a: Change, b: Change): boolean => {
    if (a.stories !== b.stories) return a.stories > b.stories;
    return a.day === b.day ? a.id < b.id : a.day > b.day;
  };
  let wide: Change | null = null;
  let tall: Change | null = null;
  for (const c of changes)
    if (c.feet === 0) {
      if (!tall || isBefore(c, tall)) tall = c;
    } else if (!wide || c.feet > wide.feet || (c.feet === wide.feet && isBefore(c, wide))) wide = c;
  return (!wide || (tall && tall.stories > wide.stories) ? tall! : wide).id;
}

/**
 * A project's jobs, checked against its members and the links that say two are the same work: each
 * alteration judged to change floor area or use that has not ended stands in one job and no other
 * thing does. The jobs are taken one by one from the permits that links tie together: the counted
 * one, those linked to it, and those a third ties to it that were never asked of beside it.
 */
export function traceSpaceJobs(
  item: DerivedItem,
  things: ReadonlyMap<string, ThingSummary>,
  work: TracedWork
): Unexplained[] {
  const changing = (key: string): ThingSummary | null => {
    const s = things.get(key);
    if (!s || !['alteration', 'space-alteration'].includes(s.thing.values.kind)) return null;
    return SPACE_QUESTIONS.some((q) => s.thing.values[SPACE_VALUE[q]] === 'yes') ? s : null;
  };
  const members = new Set(item.from.map((id) => id.replace(/^thing#/, '')));
  const open = new Set<string>();
  const ended = new Set<string>();
  for (const key of members) {
    const s = changing(key);
    if (s) (s.thing.values.state === 'ended' ? ended : open).add(key);
  }
  if (open.size === 0 && item.values.spaceJobs === undefined) return [];

  const same = (key: string): string[] => [...(work.same.get(key) ?? [])];
  const wasAsked = (a: string, b: string): boolean =>
    work.asked.has(`${a} ${b}`) || work.asked.has(`${b} ${a}`);
  const expected: string[] = [];
  while (open.size > 0) {
    // Everything links reach from one of those left, through those left and the ended ones.
    const reached: string[] = [];
    const next = [[...open][0]];
    while (next.length > 0) {
      const key = next.pop()!;
      if (reached.includes(key) || !(open.has(key) || ended.has(key))) continue;
      reached.push(key);
      next.push(...same(key));
    }
    const standing = reached.filter((key) => open.has(key));
    const main = `permit:${countsBy(standing.map((key) => changeOf(things.get(key)!)))}`;
    const near = same(main).filter((key) => reached.includes(key));
    const over = new Set(near.flatMap(same).filter((key) => standing.includes(key)));
    const bridged = [...over].filter(
      (key) => key !== main && !near.includes(key) && !wasAsked(main, key)
    );
    const job = [main, ...near.filter((key) => open.has(key)), ...bridged];
    const elsewhere = job.flatMap(same).filter((key) => {
      const s = members.has(key) ? null : changing(key);
      return s !== null && s.thing.values.state !== 'ended';
    });
    const states = job.map((key) => things.get(key)!.thing.values.state);
    for (const key of job) open.delete(key);
    expected.push(
      jobText({
        permits: job.map(idIn),
        counted: idIn(main),
        state: states.includes('delivered') ? 'delivered' : 'open',
        bridged: bridged.map(idIn),
        elsewhere: elsewhere.map(idIn)
      })
    );
  }
  const jobs = JSON.parse(item.values.spaceJobs ?? '[]') as Parameters<typeof jobText>[0][];
  if (
    jobs.length > 0 === (item.values.spaceJobs !== undefined) &&
    jobs.map(jobText).sort().join(' ') === expected.sort().join(' ')
  )
    return [];
  return [
    {
      thing: `project:${item.about.id}`,
      item: item.id,
      claim: 'spaceJobs',
      why: WHY.spaceJobsDiffer
    }
  ];
}
const idIn = (key: string): string => key.slice('permit:'.length);
/** A job as text, its lists in one order, each id once. */
const jobText = (job: {
  permits: string[];
  counted: string;
  state: string;
  bridged?: string[];
  elsewhere?: string[];
}): string =>
  [job.permits, [job.counted], [job.state], job.bridged ?? [], job.elsewhere ?? []]
    .map((ids) => [...new Set(ids)].sort().join(','))
    .join('/');
