import type { DerivedItem, Measure } from '../lib/claim';
import { SPACE_SOURCES } from '../lib/evidence';
import { areaFigure, parseAreaFigure, type FloorUse, type Use } from '../lib/uses';
import { areaNumbers, type StatedArea } from './area-words';
import { resolveEvents } from './events';
import { historyKindOf, type HeldClaim, type ThingClaims } from './gather';
import { OFFICE_EVENTS, type HistoryKind } from './kinds';
import type { loadAllThings } from './load';
import type { LotOf } from './lot-hows';
import { derived, eventItem, thingItems } from './resolve';
import {
  matches,
  OFFICE_FIGURE,
  type AreaSpeaker,
  type ClaimMatch,
  type FloorAreaRow,
  type HistoryRules
} from './rules';
import {
  admitted,
  formOf,
  SPACE_QUESTIONS,
  type Judged,
  type SpaceQuestion,
  type SpaceReading
} from './space';
import { SPACE_VALUE, STORIES_ADDED } from './space-values';
import type { ThingSummary } from './summary';
import type { Support } from './support';
import { thingEntry } from './thing';

/**
 * Floor area and use, laid over the history: the permits that change them and no count of homes
 * become things of their own kind, and the things held before gain values and figures. Nothing is
 * added up, and nothing else of a thing held before moves.
 */

/** Why a claim of the sources of floor area and use is in no item and on no list, in words. */
export const PASSED_BY = {
  unsure: 'of a new permit left out as unsure of what it changes',
  'not-admitted': 'of a new permit judged to change neither floor area nor use',
  'not-judged': 'of a new permit with no committed answer, or with no bar to read it at',
  'not-asked': 'of a thing the history does not hold, of which nothing is asked',
  'form-alone': "a held permit's form of its uses, which its question alone reads",
  link: 'of a held thing, naming another record; the grouping reads it',
  'no-size': 'of a held thing, giving no floor area that can be right',
  'no-row': 'of a held thing, whose kind has no row for the floor area it gives'
} as const;
export type PassedBy = keyof typeof PASSED_BY;

export interface SpaceCounts {
  asked: number;
  /** With a stored answer; the rest are read as nothing, not as unsure. */
  answered: number;
  unanswered: number;
  /** Judged to add or remove floor area, to change a use or to make homes from a garage. */
  admitted: { heldBefore: number; new: number };
  /** Permits nothing held before, not admitted, with a question judged unsure: they get no item. */
  unsure: number;
  /** Each question's judgments, under a set bar or by a reader. */
  byChange: Record<SpaceQuestion, Record<Judged, number>>;
  /** By `<kind> <side>`, and `planning-case officeAllocated`. */
  figures: Record<string, number>;
  /** Of the office limit's entries: on a held case with a day, without one, and on no held case. */
  allocations: { placed: number; undated: number; noCase: number };
  /** Planning's rows of nothing but 0, and single areas below zero: neither is floor area. */
  leftOut: { allZero: number; negative: number };
  /** Sizes stated in words whose side the thing's kind has no row for, by `<kind> <side>`. */
  noRow: Record<string, number>;
  /** By source, the claims of floor area about things the history has no resolved item for. */
  notHeld: Record<string, number>;
  /** By source and why, the claims of SPACE_SOURCES in no item and on no list of unused claims. */
  passedBy: Record<string, Partial<Record<PassedBy, number>>>;
}

export interface SpaceOverlay {
  /** Items for things not held before, and the changed items of those that were. */
  things: DerivedItem[];
  events: DerivedItem[];
  figures: DerivedItem[];
  /**
   * unsure#<permit>, event 'judgment': a new permit left out as unsure, which has no item of
   * its own, with the chance of each question judged so, from the answer.
   */
  unsure: DerivedItem[];
  counts: SpaceCounts;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const add = (into: Record<string, number>, name: string): void => {
  into[name] = (into[name] ?? 0) + 1;
};
const isWords = (s: AreaSpeaker): s is { words: true } => 'words' in s;

/** The table's rows of one kind that give a side, or the office limit's. */
const rowsOf = (kind: HistoryKind, rules: HistoryRules): FloorAreaRow[] =>
  rules.floorArea.rows.filter((r) => r.kind === kind);

/** Why a claim about a thing held before, which none of its figures or events rests on, is passed by. */
function whyPassed(c: HeldClaim): PassedBy {
  if (c.link !== null) return 'link';
  if (c.field === 'proposed_use') return 'form-alone';
  const isSize = ([name, value]: [string, number]): boolean =>
    name === OFFICE_FIGURE || (parseAreaFigure(name) !== null && value > 0);
  return !c.implausible && Object.entries(c.figures).some(isSize) ? 'no-row' : 'no-size';
}

/** Whether a question is judged at all: by a reader, or an answer under a set bar. */
function isJudged(r: SpaceReading, q: SpaceQuestion, rules: HistoryRules): boolean {
  const c = r.changes[q];
  if (!c) return false;
  const { bars, unsureFrom } = rules.space;
  return c.by === 'hand-read' || (c.chance !== null && bars[q] !== null && unsureFrom[q] !== null);
}

/** What a reading puts on the thing's item; a question or a side with no judgment puts nothing. */
function valuesOf(r: SpaceReading, t: ThingClaims, rules: HistoryRules): Record<string, string> {
  const out: Record<string, string> = {};
  const kind = historyKindOf(t);
  const given = (uses: Use[]): boolean =>
    uses.length > 0 || (r.answer !== null && rules.space.useBar !== null);
  // A new building is asked of its uses after the work alone, a demolition before it alone.
  if (kind !== 'building' && given(r.usesBefore)) out.usesBefore = r.usesBefore.join(',');
  if (kind !== 'demolition' && given(r.usesAfter)) out.usesAfter = r.usesAfter.join(',');
  for (const q of SPACE_QUESTIONS) {
    if (!isJudged(r, q, rules)) continue;
    const { judged, chance, by, why } = r.changes[q]!;
    out[SPACE_VALUE[q]] = judged;
    if (chance !== null) out[`${SPACE_VALUE[q]}Chance`] = String(chance);
    out[`${SPACE_VALUE[q]}By`] = by;
    if (why !== undefined) out[`${SPACE_VALUE[q]}Why`] = why;
  }
  if (out[SPACE_VALUE.adds_floor_area] === 'yes') {
    // Forms leave the stories of today at 0 beside those of the whole building: that states none.
    const added = formOf(t).map(({ stories: [before, after] }) =>
      before === null || before === 0 || after === null ? 0 : after - before
    );
    const most = Math.max(0, ...added);
    if (most > 0) out[STORIES_ADDED] = String(most);
  }
  return out;
}

/** A value for a figure: a claim's own, or a number in a claim's words, by its answer. */
interface Candidate {
  value: number;
  claim: HeldClaim;
  answer?: string;
}

function supportOf(group: Candidate[]): Support {
  if (new Set(group.map((c) => c.value)).size > 1) return 'conflicting';
  return new Set(group.map((c) => c.claim.measure)).size >= 2 ? 'corroborated' : 'single';
}

/** A figure's item, from its candidates in order of preference: the first gives the value. */
function figureItem(o: {
  t: ThingClaims;
  row: FloorAreaRow;
  /** The event the figure stands at, by name, and its item where the thing has it. */
  at: string;
  event: DerivedItem | null;
  /** The day where the thing lacks the event and the source of the size states it. */
  when?: DerivedItem['when'];
  figure: string;
  id: string;
  group: Candidate[];
  rules: HistoryRules;
  values?: Record<string, string>;
}): DerivedItem {
  const { t, row, group } = o;
  const picked = group[0].claim.id;
  const ids = new Set(group.flatMap((c) => [c.claim.id, ...(c.answer ? [c.answer] : [])]));
  ids.delete(picked);
  const measures: Measure[] = [...new Set(group.map((c) => c.claim.measure))].sort(cmp);
  return derived({
    id: o.id,
    about: t.subject,
    event: 'history-figure',
    when: o.event?.when ?? o.when ?? null,
    figures: { value: group[0].value },
    values: {
      event: o.at,
      figure: o.figure,
      support: supportOf(group),
      measures: measures.join(','),
      picked,
      claimed: JSON.stringify(
        group.map((c) => ({
          claim: c.claim.id,
          ...(c.answer ? { answer: c.answer } : {}),
          value: c.value
        }))
      ),
      ...(o.event ? { eventId: o.event.id } : {}),
      ...o.values
    },
    rule: {
      id: `history/floor-area/${row.kind}/${row.event}/${row.side ?? row.figure}`,
      version: o.rules.floorArea.version
    },
    from: [picked, ...[...ids].sort(cmp)]
  });
}

/**
 * The sizes the thing's words state, each as often as it counts: a place quoted in the same words
 * once, whatever its side; a whole building's size once; a size added, removed or converted as
 * often as the description that states it most.
 */
function sizesOf(t: ThingClaims, stated: StatedArea[]): StatedArea[] {
  if (stated.length === 0) return [];
  const words = new Map(areaNumbers(t).map((n) => [`area-words#${t.key}#${n.index}`, n.words]));
  const quoted = new Set<string>();
  const places = stated.filter((s) => {
    const text = words.get(s.answer);
    if (text === undefined) return true;
    const place = JSON.stringify([s.claim, text.toLowerCase()]);
    if (quoted.has(place)) return false;
    quoted.add(place);
    return true;
  });
  const same = new Map<string, Map<string, StatedArea[]>>();
  for (const s of places) {
    const name = JSON.stringify([s.side, s.use, s.squareFeet]);
    const byClaim = same.get(name) ?? new Map<string, StatedArea[]>();
    byClaim.set(s.claim, [...(byClaim.get(s.claim) ?? []), s]);
    same.set(name, byClaim);
  }
  const kept = new Set<StatedArea>();
  for (const byClaim of same.values()) {
    const most = [...byClaim.values()].reduce((a, b) => (b.length > a.length ? b : a));
    const whole = most[0].side === 'before' || most[0].side === 'after';
    for (const s of whole ? most.slice(0, 1) : most) kept.add(s);
  }
  return places.filter((s) => kept.has(s));
}

/** The square feet each claim that speaks for floor area gives, by figure name. */
function givenBy(
  t: ThingClaims,
  rows: FloorAreaRow[],
  counts: SpaceCounts
): Map<HeldClaim, Map<string, number>> {
  const out = new Map<HeldClaim, Map<string, number>>();
  const speakers = rows
    .filter((r) => r.side !== undefined)
    .flatMap((r) => r.speaks.filter((s): s is ClaimMatch => !isWords(s)));
  for (const c of t.claims) {
    if (c.implausible || !speakers.some((m) => matches(m, c))) continue;
    const areas = Object.entries(c.figures).filter(([name]) => parseAreaFigure(name));
    if (areas.length === 0) continue;
    if (areas.every(([, value]) => value === 0)) {
      counts.leftOut.allZero++;
      continue;
    }
    counts.leftOut.negative += areas.filter(([, value]) => value < 0).length;
    out.set(c, new Map(areas.filter(([, value]) => value >= 0)));
  }
  return out;
}

/** The figures of floor area and office space of one thing, of a kind the table has rows for. */
function areaFigures(o: {
  t: ThingClaims;
  kind: HistoryKind;
  events: DerivedItem[];
  sizes: StatedArea[];
  rules: HistoryRules;
  counts: SpaceCounts;
}): DerivedItem[] {
  const { t, kind, events, sizes, rules, counts } = o;
  const rows = rowsOf(kind, rules);
  const given = givenBy(t, rows, counts);
  const hasOffice = t.claims.some((c) => c.figures[OFFICE_FIGURE] !== undefined);
  if (given.size === 0 && sizes.length === 0 && !hasOffice) return [];
  const claims = new Map(t.claims.map((c) => [c.id, c]));
  const out: DerivedItem[] = [];
  const times = new Map<string, number>();
  const push = (item: Omit<Parameters<typeof figureItem>[0], 't' | 'rules'>): void => {
    const n = (times.get(item.id) ?? 0) + 1;
    times.set(item.id, n);
    out.push(figureItem({ ...item, id: n === 1 ? item.id : `${item.id}#${n}`, t, rules }));
    add(counts.figures, `${kind} ${item.row.side ?? item.row.figure}`);
  };

  const candidateOf = (s: StatedArea): Candidate => ({
    value: s.squareFeet,
    claim: claims.get(s.claim)!,
    answer: s.answer
  });
  /** Whether a row's sizes are of the whole building: one measure, so its sources share a figure. */
  const isWhole = (row: FloorAreaRow): boolean => row.side === 'before' || row.side === 'after';
  /** Of each row, by use: what its speakers give in their order; of work, what its lists give. */
  const byRow = new Map(
    rows.map((row) => {
      const byUse = new Map<FloorUse | 'parking', Candidate[]>();
      const put = (use: FloorUse | 'parking', c: Candidate): void => {
        byUse.set(use, [...(byUse.get(use) ?? []), c]);
      };
      for (const speaker of row.side === undefined ? [] : row.speaks) {
        if (isWords(speaker)) {
          if (isWhole(row))
            for (const s of sizes) if (s.side === row.side) put(s.use, candidateOf(s));
          continue;
        }
        for (const [claim, areas] of given)
          if (matches(speaker, claim))
            for (const [name, value] of areas) {
              const parsed = parseAreaFigure(name)!;
              if (parsed.side === row.side) put(parsed.use, { value, claim });
            }
      }
      return [row, byUse];
    })
  );
  // Work is stated piece by piece, each statement a figure. A list's size is the statement's of
  // the same value, whichever row speaks for the words; in a row that both speak for, else a lone
  // one's. Only of its own side: floor the list tells by its use before the work and the words by
  // its use after it is two figures, however equal.
  const joined = new Set<StatedArea>();
  for (const [row, byUse] of byRow) {
    if (isWhole(row)) continue;
    for (const [use, listed] of byUse) {
      const stated = sizes.filter((s) => s.side === row.side && s.use === use && !joined.has(s));
      const same =
        stated.find((s) => listed.some((c) => c.value === s.squareFeet)) ??
        (stated.length === 1 && row.speaks.some(isWords) ? stated[0] : undefined);
      if (!same) continue;
      joined.add(same);
      listed.push(candidateOf(same));
    }
  }

  for (const [row, byUse] of byRow) {
    if (row.side === undefined) {
      for (const f of officeFigures(t, row, events, counts)) push(f);
      continue;
    }
    const { side } = row;
    const named = (name: string | undefined): DerivedItem | undefined =>
      name === undefined ? undefined : events.find((e) => e.values.event === name);
    const main = named(row.event);
    const event = main ?? named(row.else) ?? null;
    const at = event?.values.event ?? row.else ?? row.event;

    const groups = [...byUse].map(([use, group]) => ({ use, group }));
    if (!isWhole(row) && row.speaks.some(isWords))
      for (const s of sizes)
        if (s.side === side && !joined.has(s)) groups.push({ use: s.use, group: [candidateOf(s)] });
    for (const { use, group } of groups) {
      const figure = areaFigure(side, use);
      const { claim } = group[0];
      // A list of work done states the day itself, where the thing has no such event.
      const ownDay = !main && claim.event === 'completed' && claim.when !== null;
      const place = ownDay ? { at: row.event, event: null, when: claim.when } : { at, event };
      push({ row, ...place, figure, id: `figure#${t.key}:${place.at}:${figure}`, group });
    }
  }
  return out;
}

/** The office limit's figures at one event, one for each entry: at its event, or with no day. */
function officeFigures(
  t: ThingClaims,
  row: FloorAreaRow,
  events: DerivedItem[],
  counts: SpaceCounts
): Omit<Parameters<typeof figureItem>[0], 't' | 'rules'>[] {
  const entries = t.claims.filter(
    (c) =>
      c.figures[OFFICE_FIGURE] !== undefined && row.speaks.some((s) => !isWords(s) && matches(s, c))
  );
  const candidate = (claim: HeldClaim): Candidate => ({
    value: claim.figures[OFFICE_FIGURE],
    claim
  });
  const periodOf = (c: HeldClaim): Record<string, string> =>
    c.values.period ? { period: c.values.period } : {};
  const out: ReturnType<typeof officeFigures> = [];
  const dated = new Set<HeldClaim>();
  for (const event of events) {
    if (event.values.event !== row.event) continue;
    const group = event.from.flatMap((id) => entries.filter((c) => c.id === id));
    if (group.length === 0) continue;
    for (const c of group) {
      dated.add(c);
      out.push({
        row,
        at: row.event,
        event,
        figure: OFFICE_FIGURE,
        id: `figure#${event.id.slice('event#'.length)}:${OFFICE_FIGURE}`,
        group: [candidate(c)],
        values: periodOf(c)
      });
    }
  }
  counts.allocations.placed += dated.size;
  for (const c of entries) {
    if (dated.has(c)) continue;
    counts.allocations.undated++;
    out.push({
      row,
      at: row.event,
      event: null,
      figure: OFFICE_FIGURE,
      id: `figure#${t.key}:${row.event}:${c.values.period ?? 'undated'}:${OFFICE_FIGURE}`,
      group: [candidate(c)],
      values: periodOf(c)
    });
  }
  return out;
}

export function emptySpaceCounts(): SpaceCounts {
  return {
    asked: 0,
    answered: 0,
    unanswered: 0,
    admitted: { heldBefore: 0, new: 0 },
    unsure: 0,
    byChange: Object.fromEntries(
      SPACE_QUESTIONS.map((q) => [q, { yes: 0, no: 0, unsure: 0 }])
    ) as SpaceCounts['byChange'],
    figures: {},
    allocations: { placed: 0, undated: 0, noCase: 0 },
    leftOut: { allZero: 0, negative: 0 },
    noRow: {},
    notHeld: {},
    passedBy: {}
  };
}

/**
 * What the answers, Planning's areas, the office limit and the lists of offices lost add to the
 * history. A permit of type 3 or 8 that the history called unresolved, or that no other source
 * holds, becomes a space alteration when it is admitted, resolved from all its claims. Every other
 * thing keeps its kind, its days and its state, and gains values and figures only; a claim one of
 * those figures rests on leaves its lists of unused claims. A new permit that is not admitted gets
 * no thing, and one that is unsure goes to `unsure`.
 */
export function overlaySpace(o: {
  base: { summaries: ReadonlyMap<string, ThingSummary> };
  all: Pick<ReturnType<typeof loadAllThings>, 'things'>;
  readings: Map<string, SpaceReading>;
  stated: Map<string, StatedArea[]>;
  rules: HistoryRules;
  lots: ReadonlyMap<string, LotOf>;
}): SpaceOverlay {
  const { base, all, readings, stated, rules, lots } = o;
  const counts = emptySpaceCounts();
  const out: Omit<SpaceOverlay, 'counts'> = { things: [], events: [], figures: [], unsure: [] };

  for (const key of [...all.things.keys()].sort(cmp)) {
    const t = all.things.get(key)!;
    const held = base.summaries.get(key);
    const reading = readings.get(key);
    const isAdmitted = reading !== undefined && admitted(reading);
    const passBy = (used: ReadonlySet<string>, why: (c: HeldClaim) => PassedBy): void => {
      for (const c of t.claims) {
        if (!SPACE_SOURCES.includes(c.source) || used.has(c.id)) continue;
        const by: Partial<Record<string, number>> = (counts.passedBy[c.source] ??= {});
        by[why(c)] = (by[why(c)] ?? 0) + 1;
      }
    };
    if (reading) {
      counts.asked++;
      counts[reading.answer === null ? 'unanswered' : 'answered']++;
      const judged = SPACE_QUESTIONS.filter((q) => isJudged(reading, q, rules));
      for (const q of judged) counts.byChange[q][reading.changes[q]!.judged]++;
      if (isAdmitted) counts.admitted[held ? 'heldBefore' : 'new']++;
      const unsure = judged.filter((q) => reading.changes[q]!.judged === 'unsure');
      if (!held && !isAdmitted && unsure.length > 0) {
        counts.unsure++;
        out.unsure.push(unsureItem(t, reading, unsure, rules));
      }
    }
    if (!held && !isAdmitted) {
      const judged = SPACE_QUESTIONS.flatMap((q) =>
        reading && isJudged(reading, q, rules) ? [reading.changes[q]!.judged] : []
      );
      const why = judged.includes('unsure')
        ? 'unsure'
        : judged.length > 0
          ? 'not-admitted'
          : reading
            ? 'not-judged'
            : 'not-asked';
      passBy(new Set(), () => why);
    }

    const kindBefore = held?.thing.values.kind as HistoryKind | undefined;
    const isNewKind = isAdmitted && (kindBefore === undefined || kindBefore === 'unresolved');
    const kind = isNewKind ? 'space-alteration' : kindBefore;
    const sizes = sizesOf(t, stated.get(key) ?? []);
    const wordRows = new Set(
      (kind === undefined ? [] : rowsOf(kind, rules))
        .filter((r) => r.speaks.some(isWords))
        .map((r) => r.side)
    );
    for (const s of sizes)
      if (!wordRows.has(s.side)) add(counts.noRow, `${kind ?? 'no item'} ${s.side}`);
    const values = reading && kind ? valuesOf(reading, t, rules) : {};

    if (kind === undefined || kind === 'unresolved') {
      for (const c of t.claims) {
        if (!SPACE_SOURCES.includes(c.source) || t.subject.type === 'building') continue;
        if (c.figures[OFFICE_FIGURE] !== undefined) counts.allocations.noCase++;
        else if (Object.keys(c.figures).some((name) => parseAreaFigure(name)))
          add(counts.notHeld, c.source);
      }
      if (held) passBy(new Set(), whyPassed);
      if (held && Object.keys(values).length > 0) out.things.push(withValues(held.thing, values));
      continue;
    }

    if (isNewKind) {
      const eventsResult = resolveEvents(t, kind, rules);
      const events = eventsResult.events.map((e) => eventItem(e, t.subject));
      const figures = areaFigures({ t, kind, events, sizes, rules, counts });
      const claimIds = new Set(t.claims.map((c) => c.id));
      const entry = thingEntry({
        t,
        kind,
        rules,
        events: eventsResult.events,
        figures: {
          figures: [],
          used: new Set(figures.flatMap((f) => f.from.filter((id) => claimIds.has(id)))),
          notHomes: new Set(),
          leftOutFigures: []
        },
        eventsResult,
        lots
      });
      const [thing] = thingItems({ entry, events: [], figures: [] }, rules);
      out.things.push(withValues(thing, values));
      out.events.push(...events);
      out.figures.push(...figures);
      continue;
    }

    const office = t.claims.some((c) => c.figures[OFFICE_FIGURE] !== undefined)
      ? resolveEvents(t, kind, rules)
          .events.filter((e) => OFFICE_EVENTS.includes(e.event))
          .map((e) => eventItem(e, t.subject))
      : [];
    const figures = areaFigures({
      t,
      kind,
      events: [...held!.events, ...office],
      sizes,
      rules,
      counts
    });
    const used = new Set(figures.flatMap((f) => f.from));
    const thing = withoutUsed(held!.thing, used);
    passBy(new Set([...used, ...office.flatMap((e) => e.from)]), whyPassed);
    if (thing !== held!.thing || Object.keys(values).length > 0)
      out.things.push(withValues(thing, values));
    out.events.push(...office);
    out.figures.push(...figures);
  }
  return { ...out, counts };
}

const withValues = (item: DerivedItem, values: Record<string, string>): DerivedItem => ({
  ...item,
  values: { ...item.values, ...values }
});

const UNUSED = 'unused.';
/** The item with the claims named off its lists of unused claims; the item itself when none is on. */
function withoutUsed(item: DerivedItem, used: ReadonlySet<string>): DerivedItem {
  let changed = false;
  const values = Object.fromEntries(
    Object.entries(item.values).flatMap(([name, text]) => {
      if (!name.startsWith(UNUSED)) return [[name, text]];
      const listed = JSON.parse(text) as string[];
      const left = listed.filter((id) => !used.has(id));
      if (left.length === listed.length) return [[name, text]];
      changed = true;
      return left.length > 0 ? [[name, JSON.stringify(left)]] : [];
    })
  );
  return changed ? { ...item, values } : item;
}

const unsureItem = (
  t: ThingClaims,
  reading: SpaceReading,
  unsure: SpaceQuestion[],
  rules: HistoryRules
): DerivedItem =>
  derived({
    id: `unsure#${t.key}`,
    about: t.subject,
    event: 'judgment',
    when: null,
    figures: Object.fromEntries(unsure.map((q) => [q, reading.changes[q]!.chance!])),
    values: {},
    rule: { id: 'history/space/unsure', version: rules.space.version },
    from: [reading.answer!]
  });
