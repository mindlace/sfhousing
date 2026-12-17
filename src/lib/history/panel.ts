/**
 * A project's panel (docs/dev/history-page.md, "The page"): homes at each stage, the Planning
 * track and the permit track with every event, its day or range, its support and its sources, how
 * long it has been quiet, and a note. Pure: no clock, no IO. Counts come from count.ts and days
 * from the plan (lots.ts), so the panel says what the map and the headline show.
 */
import { formatShortMonthYear } from '$lib/fzp/format';
import { utcParts } from '$lib/fzp/time';
import { COMPLETE_HOLD_DAYS } from '$lib/map/timelapse/constants';
import { demolitionHomes, groupHomes, homesBeforeDelivery, homesCounted, type Span } from './count';
import { HOMES_STAGE, NOTES, SUPPORT, THING_TITLE, eventLabel, sourceName, whenText } from './copy';
import { dayOfText, earliestDay, knownFrom, type Day, type DayText } from './days';
import type { HistoryFile, NewBuilding, PanelThing, PlanningCase, Project, Thing } from './file';
import { planHistory, type HistoryPlan, type LotPlan } from './lots';
import { QUIET_DAYS, oneBuildingGroup, type BuildingPlan } from './phases';

/** One source of an event, its entries of one name together (an image reading's two images). */
export interface PanelSource {
  name: string;
  /** Its http(s) links, each once: the panel links nothing else. */
  links: string[];
  title: string | null;
  quote: string | null;
}

export interface PanelEvent {
  label: string;
  /** As written: a day, a month, a year, or an image's range. */
  when: string;
  support: string;
  sources: PanelSource[];
}

/** One thing of the project: its title, what is so of it on the day, and its events in order. */
export interface PanelRow {
  id: string;
  title: string;
  /** Notes about this permit alone (ruling R77), judged on what is dated by the day. */
  note: string | null;
  events: PanelEvent[];
}

/**
 * A track's rows: `now` the events dated by the playhead's day (and things with none at all),
 * `later` the events dated after it, under the divider (ruling R76).
 */
export interface PanelTrack {
  now: PanelRow[];
  later: PanelRow[];
}

export interface PanelHomes {
  stage: string;
  /** null: some were removed, none counted ("not recorded"). */
  homes: number | null;
  /** Some counted and more not recorded. */
  more?: true;
  /** Where a building has several permits: the permit its homes come from. */
  from?: string;
  /** Stalled: the month the earliest stall holding the day began. */
  since?: string;
}

export interface PanelView {
  name: string;
  /** The state on the day: only what is dated on or before it. */
  homes: PanelHomes[];
  /** The day's month, for the divider ("After Jun 2015"). */
  after: string;
  tracks: { planning: PanelTrack; permit: PanelTrack };
  /** The last day it was heard from, when that is more than two years before the day. */
  quietSince: DayText | null;
  /** Notes true of the whole project. */
  note: string | null;
}

const plans = new WeakMap<HistoryFile, HistoryPlan>();

/** The file's plan, made once per file. */
export function planOf(f: HistoryFile): HistoryPlan {
  let plan = plans.get(f);
  if (!plan) plans.set(f, (plan = planHistory(f)));
  return plan;
}

/** A thing's number: its id less the kind ('permit:2015…' → '2015…'). */
const numberOf = (id: string) => id.slice(id.indexOf(':') + 1);

/** An http(s) link as given, or null for anything else. */
function safeLink(link: string | undefined): string | null {
  if (!link) return null;
  try {
    const url = new URL(link);
    return url.protocol === 'https:' || url.protocol === 'http:' ? link : null;
  } catch {
    return null;
  }
}

function textOfDay(day: Day): DayText {
  const { y, m, d } = utcParts(day);
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Sources of one name together, in order, each link once; the first title and quote kept. */
function sourcesOf(sources: PanelThing['events'][number]['sources']): PanelSource[] {
  const out: PanelSource[] = [];
  for (const s of sources) {
    const name = sourceName(s.name);
    let found = out.find((o) => o.name === name);
    if (!found) out.push((found = { name, links: [], title: null, quote: null }));
    const link = safeLink(s.link);
    if (link && !found.links.includes(link)) found.links.push(link);
    found.title ??= s.title ?? null;
    found.quote ??= s.quote ?? null;
  }
  return out;
}

type BucketEvent = PanelThing['events'][number];

/**
 * The first day of an event's date; a range's is its later end, the day it is known by. An undated
 * one is kept with what is so on the day.
 */
const eventDay = (e: BucketEvent): Day | null => (e.when === null ? null : earliestDay(e.when));

function eventOf(e: BucketEvent): PanelEvent {
  return {
    label: eventLabel(e.event),
    when: whenText(e.when, e.range?.after),
    support: SUPPORT[e.support] ?? e.support,
    sources: sourcesOf(e.sources)
  };
}

/** A track's things split at the day: what is dated by it, and after the divider what is not. */
function trackOf(
  ts: Thing[],
  things: PanelThing[],
  day: Day,
  notes: Map<string, string[]>
): PanelTrack {
  const now: PanelRow[] = [];
  const later: PanelRow[] = [];
  for (const t of ts) {
    const own = things.find((x) => x.id === t.id);
    const order = (e: BucketEvent) => eventDay(e) ?? Number.POSITIVE_INFINITY;
    const events = (own?.events ?? [])
      .map((e, i) => ({ e, i }))
      .sort((a, b) => order(a.e) - order(b.e) || a.i - b.i)
      .map(({ e }) => e);
    const before = events.filter((e) => {
      const d = eventDay(e);
      return d === null || d <= day;
    });
    const after = events.filter((e) => !before.includes(e));
    const title = `${THING_TITLE[t.kind]} ${numberOf(t.id)}`;
    const note = notes.get(t.id);
    if (before.length > 0 || after.length === 0)
      now.push({
        id: t.id,
        title,
        note: note && note.length > 0 ? note.join(' · ') : null,
        events: before.map(eventOf)
      });
    if (after.length > 0) later.push({ id: t.id, title, note: null, events: after.map(eventOf) });
  }
  return { now, later };
}

const positive = (n: number | null | undefined): n is number =>
  n !== null && n !== undefined && n > 0;

const by = (text: DayText | null | undefined, day: Day) =>
  text !== null && text !== undefined && dayOfText(text) <= day;

/** A case's day: filed, else its first event. */
const caseDay = (t: PlanningCase): DayText | undefined => t.filed ?? [...t.events].sort()[0];

/**
 * Applied for (ruling R78): among cases that share a lot (directly or through another case), the
 * largest; then added across those groups. A case counts from its filing.
 */
function appliedFor(cases: PlanningCase[]): number {
  const groups: { lots: Set<string>; homes: number }[] = [];
  for (const c of cases) {
    const joined = groups.filter((g) => c.lots.some((lot) => g.lots.has(lot)));
    const merged = { lots: new Set(c.lots), homes: c.homesAppliedFor };
    for (const g of joined) {
      g.lots.forEach((lot) => merged.lots.add(lot));
      merged.homes = Math.max(merged.homes, g.homes);
      groups.splice(groups.indexOf(g), 1);
    }
    groups.push(merged);
  }
  return groups.reduce((sum, g) => sum + g.homes, 0);
}

interface ProjectSpans {
  underWay: Span[];
  stalled: Span[];
}
const spansByPlan = new WeakMap<HistoryPlan, Map<string, ProjectSpans>>();

/** The headline's under way and stalled spans (`homesCounted`), by project; made once per plan. */
function spansOf(f: HistoryFile, plan: HistoryPlan, project: string): ProjectSpans {
  let byProject = spansByPlan.get(plan);
  if (!byProject) {
    byProject = new Map();
    const projectOf = new Map(plan.buildings.map((b) => [b.id, b.project]));
    const counted = homesCounted(f, plan);
    for (const key of ['underWay', 'stalled'] as const)
      for (const s of counted[key]) {
        const id = projectOf.get(s.thing)!;
        if (!byProject.has(id)) byProject.set(id, { underWay: [], stalled: [] });
        byProject.get(id)![key].push(s);
      }
    spansByPlan.set(plan, byProject);
  }
  return byProject.get(project) ?? { underWay: [], stalled: [] };
}

const holds = (s: { from: Day; to: Day }, day: Day) => s.from <= day && day < s.to;

/**
 * Under way and stalled on `day`, exactly as the headline counts them (ruling R82), so the panels
 * add up to it; stalled with the month of the earliest stall holding the day, a building with no
 * homes count included in that month only.
 */
function activeOf(f: HistoryFile, plan: HistoryPlan, own: BuildingPlan[], p: Project, day: Day) {
  const spans = spansOf(f, plan, p.id);
  const sum = (list: Span[]) => list.filter((s) => holds(s, day)).reduce((n, s) => n + s.homes, 0);
  let since: Day | null = null;
  for (const b of own)
    for (const s of b.stalled)
      if (holds(s, day) && (since === null || s.from < since)) since = s.from;
  const out: PanelHomes[] = [];
  const underWay = sum(spans.underWay);
  if (underWay > 0) out.push({ stage: HOMES_STAGE.underWay, homes: underWay });
  const stalled = sum(spans.stalled);
  if (since !== null)
    out.push({
      stage: HOMES_STAGE.stalled,
      homes: stalled > 0 ? stalled : null,
      since: formatShortMonthYear(since)
    });
  return out;
}

/** Homes at each stage on `day`, as the headline counts them: only what is dated by then. */
function homesOf(p: Project, day: Day, active: PanelHomes[] = []): PanelHomes[] {
  let permitted = 0;
  let completed = 0;
  let removed = 0;
  let removedUnknown = 0;
  const froms = new Set<string>();
  const seen = new Set<string>();
  const inGroup = new Set<string>();
  for (const t of p.things)
    if (t.kind === 'building') t.oneBuilding?.forEach((id) => inGroup.add(id));
  const cases = p.things.filter(
    (t): t is PlanningCase =>
      t.kind === 'case' && positive(t.homesAppliedFor) && by(caseDay(t), day)
  );
  for (const t of p.things) {
    if (t.kind === 'building' && !seen.has(t.id)) {
      const group = oneBuildingGroup(t, p.things);
      for (const b of group) seen.add(b.id);
      const issued = group.filter((b) => by(b.issued ?? b.authorised, day));
      permitted += Math.max(0, ...issued.map((b) => homesBeforeDelivery(b) ?? 0));
      const changes = groupHomes(group).filter((c) => c.day <= day);
      completed += changes.reduce((sum, c) => sum + c.homes, 0);
      if (group.length > 1 && changes.length > 0) froms.add(numberOf(changes[0].thing));
    }
    if (
      t.kind === 'alteration' &&
      t.city &&
      t.city.netHomes !== 0 &&
      !inGroup.has(t.id) &&
      by(t.city.day, day)
    ) {
      if (t.city.netHomes > 0) completed += t.city.netHomes;
      else removed -= t.city.netHomes;
    }
    if (t.kind === 'demolition' && by(t.completed, day)) {
      const homes = demolitionHomes(t);
      // A recorded 0 says no homes went, and prints nothing (ruling R94).
      if (homes === null && t.homesRemoved !== 0) removedUnknown++;
      else removed += homes ?? 0;
    }
  }
  const out: PanelHomes[] = [];
  const applied = appliedFor(cases);
  if (applied > 0) out.push({ stage: HOMES_STAGE.appliedFor, homes: applied });
  if (permitted > 0) out.push({ stage: HOMES_STAGE.permitted, homes: permitted });
  out.push(...active);
  if (completed > 0) {
    const from = froms.size === 1 ? [...froms][0] : undefined;
    out.push({ stage: HOMES_STAGE.completed, homes: completed, ...(from ? { from } : {}) });
  }
  if (removed > 0)
    out.push({
      stage: HOMES_STAGE.removed,
      homes: removed,
      ...(removedUnknown > 0 ? { more: true as const } : {})
    });
  else if (removedUnknown > 0) out.push({ stage: HOMES_STAGE.removed, homes: null });
  return out;
}

/** Every day the record gives a thing. */
function recordDaysOf(t: Thing): Day[] {
  const texts: (DayText | null | undefined)[] = [t.ended?.day];
  const recorded: Day[] = [];
  if (t.kind === 'building') {
    texts.push(t.filed, t.approved, t.issued, t.authorised, t.workBegan, t.delivered);
    texts.push(t.finalCertificate, t.city?.day, ...t.certificates.map((c) => c.day));
    for (const w of [...t.images, ...t.documents]) recorded.push(knownFrom(w.by));
  } else if (t.kind === 'case') texts.push(t.filed, t.approved, ...t.events);
  else texts.push(t.issued, t.completed, t.city?.day);
  for (const text of texts) if (text) recorded.push(dayOfText(text));
  return recorded;
}

/** The thing (not a building: the plan says when those finish) finished or ended by `day`. */
function doneBy(t: Thing, day: Day): boolean {
  if (t.ended && (t.ended.day === null || dayOfText(t.ended.day) <= day)) return true;
  if (t.kind === 'building' || t.kind === 'case') return false;
  const finished = t.completed ?? (t.kind === 'alteration' ? t.city?.day : undefined);
  return finished !== undefined && dayOfText(finished) <= day;
}

/** Panel events that say a thing was finished. */
const FINISHED = new Set([
  'first-certificate',
  'certificate',
  'final-certificate',
  'permit-completed',
  'finished-seen'
]);

/** A panel event of the thing says it was finished by `day` (a first certificate the file lacks). */
function finishedInPanel(id: string, things: PanelThing[], day: Day): boolean {
  const own = things.find((x) => x.id === id);
  return (own?.events ?? []).some((e) => {
    if (!FINISHED.has(e.event) || e.when === null) return false;
    return knownFrom(e.when) <= day;
  });
}

/** The last day heard from, when it is more than two years before `day` and nothing finished. */
function quietOf(p: Project, things: PanelThing[], day: Day, own: BuildingPlan[]): Day | null {
  if (own.some((b) => b.completed !== null && b.completed <= day)) return null;
  let last: Day | null = null;
  for (const t of p.things) {
    if (doneBy(t, day) || finishedInPanel(t.id, things, day)) return null;
    for (const d of recordDaysOf(t)) if (d <= day && (last === null || d > last)) last = d;
  }
  // Every row the panel shows by the day was heard from: a month or a year as of its end, or the
  // day itself when that end is still to come.
  for (const t of things)
    for (const e of t.events) {
      if (e.when === null || earliestDay(e.when) > day) continue;
      const d = Math.min(knownFrom(e.when), day);
      if (last === null || d > last) last = d;
    }
  return last !== null && day - last > QUIET_DAYS ? last : null;
}

/** A building's span on its lots: its slots' windows. */
function spanOf(b: BuildingPlan) {
  return {
    from: Math.min(...b.slots.map((s) => s.window[0])),
    to: Math.max(...b.slots.map((s) => s.window[1])),
    completed: b.completed
  };
}

/**
 * Two buildings stand or rise on a lot at the same time: their spans meet, and not only in the
 * COMPLETE_HOLD_DAYS after the earlier-ending one's completion. The shapes step's own rule
 * (`together`, scripts/history-page/shapes.ts), by which it cut the lot; a test holds them equal.
 */
export function standTogether(
  a: { from: number; to: number; completed: number | null },
  b: { from: number; to: number; completed: number | null }
): boolean {
  const from = Math.max(a.from, b.from);
  const to = Math.min(a.to, b.to);
  if (!(to > from)) return false;
  const first = a.to <= b.to ? a : b;
  return !(
    first.completed !== null &&
    from >= first.completed &&
    to <= first.completed + COMPLETE_HOLD_DAYS
  );
}

const byLot = new WeakMap<HistoryPlan, Map<string, BuildingPlan[]>>();

/** The plan's drawn buildings by lot (shared ones and those never drawn left out). */
function buildingsByLot(plan: HistoryPlan): Map<string, BuildingPlan[]> {
  let out = byLot.get(plan);
  if (out) return out;
  out = new Map();
  for (const b of plan.buildings) {
    if (b.shared || b.slots.length === 0) continue;
    for (const lot of b.lots) out.set(lot, [...(out.get(lot) ?? []), b]);
  }
  byLot.set(plan, out);
  return out;
}

/** Several buildings were cut from one of its lots: where it stands on the lot is ours. */
function placeEstimated(b: BuildingPlan, plan: HistoryPlan): boolean {
  if (b.shared || b.slots.length === 0) return false;
  const lots = buildingsByLot(plan);
  const own = spanOf(b);
  return b.lots.some((lot) =>
    (lots.get(lot) ?? []).some((o) => o.id !== b.id && standTogether(own, spanOf(o)))
  );
}

const LOT_NOTE: Record<NonNullable<LotPlan['panelNote']>, string> = {
  'not-recorded': NOTES.notRecorded,
  'stood-not-recorded': NOTES.stoodNotRecorded,
  'next-not-recorded': NOTES.nextNotRecorded,
  shared: NOTES.shared
};

/** The last day the record gives any of `ts` by `day`; null when none. */
function lastBy(ts: Thing[], day: Day): Day | null {
  let last: Day | null = null;
  for (const t of ts)
    for (const d of recordDaysOf(t)) if (d <= day && (last === null || d > last)) last = d;
  return last;
}

/**
 * Each permit's own notes (ruling R77), by thing id, judged only on what is dated by `day`:
 * stalled since, floors estimated, approved and never begun, finished in images only.
 */
function permitNotesOf(p: Project, own: BuildingPlan[], day: Day): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (id: string, note: string) => out.set(id, [...(out.get(id) ?? []), note]);
  const buildings = p.things.filter((t): t is NewBuilding => t.kind === 'building');
  for (const b of own) {
    const stall = b.stalled.find((s) => s.from <= day && day < s.to);
    if (stall) {
      add(b.id, NOTES.stalledSince(formatShortMonthYear(stall.from)));
      if (stall.floors > 0) add(b.id, NOTES.estimate);
    }
    const thing = buildings.find((t) => t.id === b.id);
    const group = thing ? oneBuildingGroup(thing, p.things) : [];
    const approved = group.some((t) => by(t.approved, day) || by(t.issued, day));
    const begun =
      (b.start !== null && b.start.day <= day) ||
      (b.completed !== null && b.completed <= day) ||
      group.some(
        (t) =>
          by(t.workBegan, day) || by(t.delivered, day) || t.certificates.some((c) => by(c.day, day))
      );
    const ended = group.some((t) => t.ended && by(t.ended.day, day));
    const last = lastBy(group, day);
    const quiet = last !== null && day - last > QUIET_DAYS;
    if (approved && !begun && (ended || quiet)) add(b.id, NOTES.neverBegun);
    if (b.completed !== null && b.completed <= day && !group.some((t) => by(t.delivered, day)))
      add(b.id, NOTES.imagesOnly);
  }
  return out;
}

/** Notes true of the whole project: the shared lot, the estimated place, the shape, its lots. */
function projectNotesOf(
  p: Project,
  f: HistoryFile,
  plan: HistoryPlan,
  own: BuildingPlan[]
): string[] {
  const notes: string[] = [];
  for (const b of own) {
    if (b.shared) notes.push(NOTES.shared);
    if (placeEstimated(b, plan)) notes.push(NOTES.placeEstimated);
    const shape = f.shapes.buildings[b.id];
    if (!shape || shape.by === 'lot') notes.push(NOTES.shape);
    if (b.markOnly) notes.push(NOTES.markOnly);
  }
  const lots = new Set(p.things.flatMap((t) => t.lots));
  const lotNotes = new Set<NonNullable<LotPlan['panelNote']>>();
  for (const lot of lots) {
    const note = plan.lots.get(lot)?.panelNote;
    if (note) lotNotes.add(note);
  }
  // One lot whose building's shape is lost says more than another whose past is unknown: the two
  // together read as a contradiction, so the first stands alone.
  if (lotNotes.has('stood-not-recorded')) lotNotes.delete('not-recorded');
  for (const note of lotNotes) notes.push(LOT_NOTE[note]);
  return [...new Set(notes)];
}

/**
 * A project's panel at `day`, from its things' panel entries (`things`, from its bucket; none
 * gives rows with no events). `plan` defaults to the file's (`planOf`).
 */
export function panelView(
  p: Project,
  things: PanelThing[],
  f: HistoryFile,
  day: Day,
  plan: HistoryPlan = planOf(f)
): PanelView {
  const own = plan.buildings.filter((b) => b.project === p.id);
  const quiet = quietOf(p, things, day, own);
  const notes = projectNotesOf(p, f, plan, own);
  const permitNotes = permitNotesOf(p, own, day);
  return {
    name: p.name,
    homes: homesOf(p, day, activeOf(f, plan, own, p, day)),
    after: formatShortMonthYear(day),
    tracks: {
      planning: trackOf(
        p.things.filter((t) => t.kind === 'case'),
        things,
        day,
        permitNotes
      ),
      permit: trackOf(
        p.things.filter((t) => t.kind !== 'case'),
        things,
        day,
        permitNotes
      )
    },
    quietSince: quiet === null ? null : textOfDay(quiet),
    note: notes.length > 0 ? notes.join(' · ') : null
  };
}
