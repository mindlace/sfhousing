import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import type { Claim, DerivedItem } from '../lib/claim';
import { claim, linkClaim, lot, permit } from '../group/fixture';
import { buildIndex } from '../group/things';
import { repoRoot } from '../test/fixture';
import { gather } from './gather';
import { historyRepo } from './history-repo';
import { loadAllThings, loadThings } from './load';
import {
  chosenStructureBar,
  newStructureItems,
  newStructureCounts,
  newStructureWanted,
  readHandReadStructure,
  readNewStructure,
  structureBars,
  writeNewStructure,
  type NewStructureState,
  type NewStructureWanted
} from './new-structure';
import { HISTORY_RULE_PATHS, readHistoryRules, type NewStructureTable } from './rules';
import { markNewStructure } from './thing';
import { runThings } from './things';

const table: NewStructureTable = readHistoryRules(repoRoot).newStructure;
const CHANGE = 'datasf-permits-unit-change';
const NEW = 'datasf-permits-newcon';
const DAY = '2026-12-15';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'new-structure-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** An alteration permit on a lot: its status with the two counts, and its lot. */
const alteration = (
  id: string,
  on: string,
  before: number | null,
  after: number,
  description = 'Convert the building to homes'
): Claim[] => [
  claim(CHANGE, permit(id), 'status', {
    id: `s${id}`,
    day: '2019-05-01',
    field: 'status_date',
    figures:
      before === null ? { proposedHomes: after } : { existingHomes: before, proposedHomes: after },
    values: { permitType: '3', status: 'issued', description }
  }),
  linkClaim(CHANGE, permit(id), lot(on), 'blklot', { id: `l${id}` })
];

interface Spec {
  kind: string;
  state?: string;
  lots: string[];
  before?: number;
  after?: number;
}
const thingItem = (key: string, s: Spec): DerivedItem => ({
  id: `thing#${key}`,
  origin: 'derived',
  about: { type: 'permit', id: key.slice('permit:'.length) },
  event: 'history-thing',
  when: null,
  rawWhen: null,
  implausible: null,
  figures: {},
  values: { kind: s.kind, state: s.state ?? 'open', lots: s.lots.join(',') },
  link: null,
  rule: { id: 'history/thing', version: 1 },
  from: []
});
const figureItem = (key: string, figure: string, value: number): DerivedItem => ({
  ...thingItem(key, { kind: 'alteration', lots: [] }),
  id: `figure#${key}:${figure}`,
  event: 'history-figure',
  figures: { value },
  values: { event: 'permit-issued', figure },
  rule: { id: `history/figures/alteration/permit-issued/${figure}`, version: 1 }
});

const SPECS: Record<string, Spec> = {
  'permit:201901010001': { kind: 'alteration', lots: ['0001001'], before: 0, after: 12 },
  'permit:201901010002': { kind: 'alteration', lots: ['0001002'], before: 4, after: 20 },
  'permit:201901010003': { kind: 'alteration', lots: ['0001003'], before: 0, after: 9 },
  'permit:201901010004': { kind: 'alteration', lots: ['0001004'], before: 0, after: 15 },
  'permit:201901010005': { kind: 'building', lots: ['0001004'], after: 15 },
  'permit:201901010006': {
    kind: 'alteration',
    state: 'ended',
    lots: ['0001006'],
    before: 0,
    after: 30
  },
  'permit:201901010007': { kind: 'alteration', lots: ['0001007'], after: 10 },
  // An ended building stands on no lot: the alteration beside it is asked.
  'permit:201901010008': { kind: 'alteration', lots: ['0001008'], before: 0, after: 14 },
  'permit:201901010009': { kind: 'building', state: 'ended', lots: ['0001008'], after: 14 },
  // On a built lot and an empty one: asked, on the empty one only.
  'permit:201901010010': {
    kind: 'alteration',
    lots: ['0001004', '0001010'],
    before: 0,
    after: 20
  }
};
const LOTS = Object.fromEntries(
  Object.values(SPECS).flatMap((s) => s.lots.map((l) => [l, l] as [string, string]))
);

function world(changed?: string): {
  wanted: NewStructureWanted[];
} {
  const claims: Claim[] = [];
  for (const [key, s] of Object.entries(SPECS)) {
    const id = key.slice('permit:'.length);
    if (s.kind === 'building')
      claims.push(
        claim(NEW, permit(id), 'filed', { id: `f${id}`, day: '2019-01-01' }),
        linkClaim(NEW, permit(id), lot(s.lots[0]), 'blklot', { id: `l${id}` })
      );
    else
      claims.push(
        ...alteration(
          id,
          s.lots[0],
          s.before ?? null,
          s.after!,
          key === changed ? 'Erect a 12 storey building' : undefined
        ),
        ...s.lots
          .slice(1)
          .map((l) => linkClaim(CHANGE, permit(id), lot(l), 'blklot', { id: `l${id}-${l}` }))
      );
  }
  const index = buildIndex(claims, new Map(Object.entries(LOTS)));
  const thingItems = Object.entries(SPECS).map(([k, s]) => thingItem(k, s));
  const figureItems = Object.entries(SPECS).flatMap(([k, s]) => [
    ...(s.before === undefined ? [] : [figureItem(k, 'homesBefore', s.before)]),
    ...(s.after === undefined || s.kind !== 'alteration'
      ? []
      : [figureItem(k, 'homesAfter', s.after)])
  ]);
  return {
    wanted: newStructureWanted({ index, things: gather(claims), thingItems, figureItems, table })
  };
}

describe('newStructureWanted', () => {
  it('asks the same of a permit whose use another source gives, and shows no new one', () => {
    const held = alteration('201901010001', '0001001', 0, 12);
    const newer = permit('202001010001');
    const space = [
      claim('datasf-permits-use', permit('201901010001'), 'status', {
        id: 'use',
        field: 'proposed_use',
        figures: { existingStories: 2 },
        values: { proposedUse: 'apartments' }
      }),
      claim('datasf-permits-use', newer, 'status', {
        id: 'new',
        values: { permitType: '3', description: 'Reroof' }
      }),
      linkClaim('datasf-permits-use', newer, lot('0001001'), 'blklot', { id: 'new-lot' })
    ];
    const hashes = (load: typeof loadThings, claims: Claim[]) => {
      const { index, things } = load(historyRepo(temp(), claims, LOTS));
      const key = 'permit:201901010001';
      return newStructureWanted({
        index,
        things,
        thingItems: [thingItem(key, SPECS[key])],
        figureItems: [figureItem(key, 'homesBefore', 0), figureItem(key, 'homesAfter', 12)],
        table
      }).map((w) => w.hash);
    };
    const before = hashes(loadThings, held);
    expect(before).toHaveLength(1);
    expect(hashes(loadThings, [...held, ...space])).toEqual(before);
    expect(hashes(loadAllThings, [...held, ...space])).not.toEqual(before);
  });

  const ASKS =
    'asks of each alteration from no homes adding 10 or more on a lot with no building, ' +
    'and of none other';
  it(ASKS, () => {
    const { wanted } = world();
    expect(wanted.map((w) => w.thing)).toEqual([
      'permit:201901010001',
      'permit:201901010007',
      'permit:201901010008',
      'permit:201901010010'
    ]);
    expect(wanted[2].lots).toEqual(['0001008']);
    expect(wanted[3].lots).toEqual(['0001010']);
    expect((wanted[3].request.state as NewStructureState).record.sites).toEqual([
      '0001004',
      '0001010'
    ]);
    const [w] = wanted;
    expect(w.subject).toEqual({ type: 'permit', id: '201901010001' });
    expect(w.lots).toEqual(['0001001']);
    expect(w.gain).toBe(12);
    expect(wanted[1].gain).toBe(10);
    expect(w.request.model).toBe('jev-1.14.0');
    expect(Object.keys(w.request.questions)).toEqual(['new_structure']);
    expect(w.request.questions.new_structure).toEqual({
      type: 'noul',
      instructions: table.instructions
    });
    const state = w.request.state as NewStructureState;
    expect(state.guide).toBe(table.guide);
    expect(state.record.id).toBe('201901010001');
    expect(state.record.descriptions.map((d) => d.text)).toEqual(['Convert the building to homes']);
    expect(state).toMatchObject({ homes_before: 0, homes_after: 12, stories: null });
    expect(wanted[1].request.state).toMatchObject({ homes_before: null, homes_after: 10 });
    expect(state.same_lots).toEqual([]);
    expect(state.with).toEqual([]);
  });

  it('explains the fields the records show, and that the filed type does not settle it', () => {
    for (const words of [
      '`newHomes`',
      '`netHomes`',
      '`homes` is the homes a completion certifies',
      'ending `Dr`',
      'ending `Ndr`',
      '`form`',
      '`da`',
      'the largest value that source gives',
      'they do not settle the question either way',
      'a permit, a Planning case, a Planning project, a Planning record, a named building',
      '`same_lots`',
      '`with`'
    ])
      expect(table.guide).toContain(words);
  });

  it('shows the other records on the same lots', () => {
    const claims = [
      ...alteration('201901010001', '0001001', 0, 12),
      claim('datasf-permits-demolition', permit('201801010009'), 'status', {
        id: 'd9',
        day: '2018-01-01',
        field: 'status_date',
        values: { permitType: '6', description: 'Demolish a one-storey garage' }
      }),
      linkClaim('datasf-permits-demolition', permit('201801010009'), lot('0001001'), 'blklot', {
        id: 'dl9'
      })
    ];
    const index = buildIndex(claims, new Map([['0001001', '0001001']]));
    const key = 'permit:201901010001';
    const [w] = newStructureWanted({
      index,
      things: gather(claims),
      thingItems: [thingItem(key, SPECS[key])],
      figureItems: [figureItem(key, 'homesBefore', 0), figureItem(key, 'homesAfter', 12)],
      table
    });
    const state = w.request.state as NewStructureState;
    expect(state.same_lots.map((r) => r.id)).toEqual(['201801010009']);
    expect(state.same_lots[0].descriptions.map((d) => d.text)).toEqual([
      'Demolish a one-storey garage'
    ]);
  });
});

describe('newStructureItems and the stored answers', () => {
  it('keeps the answer while the state is unchanged and asks again when a claim changes', () => {
    const [w] = world().wanted;
    const items = newStructureItems(w, { type: 'noul', noul: 0.91 }, table, DAY, false);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: 'new-structure#permit:201901010001',
      origin: 'derived',
      about: { type: 'permit', id: '201901010001' },
      event: 'judgment',
      when: { day: DAY },
      figures: { newStructure: 0.91 },
      values: { state: w.hash, model: 'jev-1.14.0', version: String(table.version) },
      rule: { id: 'history/new-structure', version: table.version },
      from: ['l201901010001', 's201901010001']
    });
    expect(items[0].values.long).toBeUndefined();
    expect(
      newStructureItems(w, { type: 'noul', noul: 0.91 }, table, DAY, true)[0].values.long
    ).toBe('true');
    expect(() => newStructureItems(w, { type: 'score' } as never, table, DAY, false)).toThrow();

    const dir = temp();
    expect(readNewStructure(dir).size).toBe(0);
    writeNewStructure(dir, items);
    const again = world().wanted[0];
    expect(again.hash).toBe(w.hash);
    expect(readNewStructure(dir).get(again.hash)).toEqual(items[0]);
    const changed = world('permit:201901010001').wanted[0];
    expect(changed.thing).toBe(w.thing);
    expect(changed.hash).not.toBe(w.hash);
    expect(readNewStructure(dir).has(changed.hash)).toBe(false);
  });
});

describe('markNewStructure', () => {
  const item = (): DerivedItem => thingItem('permit:201901010001', SPECS['permit:201901010001']);

  const MARKS =
    'marks newStructure yes at or above the bar and no below, ' +
    'and no for every one when the bar is null';
  it(MARKS, () => {
    const at = item();
    markNewStructure(at, 0.8, 0.8);
    expect(at.values).toMatchObject({ newStructureChance: '0.8', newStructure: 'yes' });
    const below = item();
    markNewStructure(below, 0.799999, 0.8);
    expect(below.values).toMatchObject({ newStructureChance: '0.799999', newStructure: 'no' });
    const unset = item();
    markNewStructure(unset, 0.99, null);
    expect(unset.values).toMatchObject({ newStructureChance: '0.99', newStructure: 'no' });
    // 0.7 + 0.1 is 0.7999999999999999: compared in millionths it is at a bar of 0.8.
    const near = item();
    markNewStructure(near, 0.7 + 0.1, 0.8);
    expect(near.values.newStructure).toBe('yes');
    expect(near.values.newStructureBy).toBe('bar');
  });

  it('takes a hand-read yes or no over the chance, keeps the chance, and says so', () => {
    const yes = item();
    markNewStructure(yes, 0.4, 0.8, 'yes');
    expect(yes.values).toMatchObject({
      newStructureChance: '0.4',
      newStructure: 'yes',
      newStructureBy: 'hand-read'
    });
    const no = item();
    markNewStructure(no, 0.95, 0.8, 'no');
    expect(no.values).toMatchObject({
      newStructureChance: '0.95',
      newStructure: 'no',
      newStructureBy: 'hand-read'
    });
    const unsure = item();
    markNewStructure(unsure, 0.95, 0.8, 'unsure');
    expect(unsure.values).toMatchObject({ newStructure: 'yes', newStructureBy: 'bar' });
    // A hand reading with no answer: the reading, and no chance.
    const unasked = item();
    markNewStructure(unasked, null, 0.8, 'no');
    expect(unasked.values.newStructureChance).toBeUndefined();
    expect(unasked.values).toMatchObject({ newStructure: 'no', newStructureBy: 'hand-read' });
  });
});

describe('structureBars', () => {
  it('chooses the lowest bar at which no hand-read conversion is drawn as new', () => {
    const answers = new Map([
      ['permit:1', 0.62],
      ['permit:2', 0.9],
      ['permit:3', 0.3],
      ['permit:4', 0.97]
    ]);
    const hand = [
      { thing: 'permit:1', newStructure: 'no' as const, why: 'A conversion of a standing hotel.' },
      { thing: 'permit:2', newStructure: 'yes' as const, why: 'A new tower.' },
      { thing: 'permit:3', newStructure: 'no' as const, why: 'Storeys added.' },
      { thing: 'permit:9', newStructure: 'no' as const, why: 'Not asked.' }
    ];
    const rows = structureBars(answers, hand);
    expect(rows.map((r) => r.bar)).toEqual([0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95]);
    expect(rows[0]).toEqual({
      bar: 0.5,
      drawnNew: 3,
      handNoDrawnNew: 1,
      handYesNotDrawn: 0,
      handNoAnswered: 2
    });
    expect(rows[3]).toEqual({
      bar: 0.65,
      drawnNew: 2,
      handNoDrawnNew: 0,
      handYesNotDrawn: 0,
      handNoAnswered: 2
    });
    expect(rows[9]).toEqual({
      bar: 0.95,
      drawnNew: 1,
      handNoDrawnNew: 0,
      handYesNotDrawn: 1,
      handNoAnswered: 2
    });
    expect(chosenStructureBar(rows)).toBe(0.65);
    const always = structureBars(new Map([['permit:1', 0.99]]), [hand[0]]);
    expect(chosenStructureBar(always)).toBeNull();
    // No hand-read conversion answered: no case the bar must not pass, so no bar.
    const noConversion = structureBars(answers, [hand[1], hand[3]]);
    expect(chosenStructureBar(noConversion)).toBeNull();
  });

  it('reads the hand-read alterations, none while the file is absent', () => {
    const root = temp();
    expect(readHandReadStructure(root)).toEqual([]);
    mkdirSync(join(root, 'reference/known'), { recursive: true });
    const path = join(root, 'reference/known/new-structure.json');
    const entry = {
      thing: 'permit:201912139539',
      newStructure: 'yes',
      why: 'A 47-storey tower over a kept facade.',
      document: { title: 'Planning approval', url: 'https://example.org/a.pdf' }
    };
    writeFileSync(path, JSON.stringify({ alterations: [entry] }));
    expect(readHandReadStructure(root)).toEqual([entry]);
    writeFileSync(path, JSON.stringify({ alterations: [{ ...entry, newStructure: 'maybe' }] }));
    expect(() => readHandReadStructure(root)).toThrow(CannotRun);
    writeFileSync(path, '{');
    expect(() => readHandReadStructure(root)).toThrow(CannotRun);
    // Two readings of one permit: which decides would be the file's order.
    const twice = [entry, { ...entry, newStructure: 'no', why: 'Read again.' }];
    writeFileSync(path, JSON.stringify({ alterations: twice }));
    expect(() => readHandReadStructure(root)).toThrow(/permit:201912139539.*twice/);
  });

  it('fills the counts a manifest written before the hand readings lacks', () => {
    const old = { wanted: 251, answered: 251, unanswered: 0, lots: 127, newAtBar: 4, bar: 0.9 };
    expect(newStructureCounts(old)).toEqual({
      ...old,
      byHandRead: 0,
      byBar: 0,
      newByHandRead: 0,
      handReadNotAsked: []
    });
    const now = { ...old, byHandRead: 36, byBar: 215, newByHandRead: 21, handReadNotAsked: ['p'] };
    expect(newStructureCounts(now)).toEqual(now);
    expect(newStructureCounts(undefined)).toMatchObject({ wanted: 0, bar: null });
  });
});

describe('the things step', () => {
  const claims: Claim[] = [
    ...alteration('201901010001', 'L1', 0, 12),
    ...alteration('201901010002', 'L2', 0, 40)
  ];
  const lots = { L1: '0001001', L2: '0001002' };

  it('gives an answered alteration its chance and newStructure, an unanswered one neither', () => {
    const { root, dataDir } = withHand([]);
    const first = runThings(root, dataDir);
    expect(first.counts.newStructure).toEqual({
      wanted: 2,
      answered: 0,
      unanswered: 2,
      lots: 2,
      newAtBar: 0,
      bar: table.bar,
      byHandRead: 0,
      byBar: 0,
      newByHandRead: 0,
      handReadNotAsked: []
    });
    for (const t of first.things) {
      expect(t.values.newStructure).toBeUndefined();
      expect(t.values.newStructureChance).toBeUndefined();
    }
    // The things step asks of its own items what `history structure ask` asks of the committed.
    const { index, things } = loadThings(dataDir);
    const wanted = newStructureWanted({
      index,
      things,
      thingItems: first.things,
      figureItems: first.figures,
      table
    });
    expect(wanted.map((w) => w.thing)).toEqual(['permit:201901010001', 'permit:201901010002']);
    writeNewStructure(
      dataDir,
      newStructureItems(wanted[0], { type: 'noul', noul: 0.4 }, table, DAY, false)
    );
    const second = runThings(root, dataDir);
    expect(second.trace.unexplained).toEqual([]);
    const answered = second.things.find((t) => t.id === 'thing#permit:201901010001')!;
    expect(answered.values).toMatchObject({ newStructureChance: '0.4', newStructure: 'no' });
    const unanswered = second.things.find((t) => t.id === 'thing#permit:201901010002')!;
    expect(unanswered.values.newStructure).toBeUndefined();
    expect(second.counts.newStructure).toMatchObject({ wanted: 2, answered: 1, unanswered: 1 });
  });

  /** A repository in a fresh folder with the history's rules and these hand readings. */
  const withHand = (hand: { thing: string; newStructure: string }[]) => {
    const root = temp();
    const dataDir = historyRepo(root, claims, lots);
    for (const p of Object.values(HISTORY_RULE_PATHS)) {
      mkdirSync(join(root, 'reference/rules'), { recursive: true });
      copyFileSync(join(repoRoot, p), join(root, p));
    }
    mkdirSync(join(root, 'reference/known'), { recursive: true });
    const alterations = hand.map((h) => ({ ...h, why: 'Read by hand.' }));
    writeFileSync(
      join(root, 'reference/known/new-structure.json'),
      JSON.stringify({ alterations })
    );
    return { root, dataDir };
  };
  const answer = (root: string, dataDir: string, chances: number[]): void => {
    const first = runThings(root, dataDir);
    const { index, things } = loadThings(dataDir);
    const wanted = newStructureWanted({
      index,
      things,
      thingItems: first.things,
      figureItems: first.figures,
      table
    });
    writeNewStructure(
      dataDir,
      chances.flatMap((noul, i) =>
        newStructureItems(wanted[i], { type: 'noul', noul }, table, DAY, false)
      )
    );
  };
  const valuesOf = (r: ReturnType<typeof runThings>, key: string) =>
    r.things.find((t) => t.id === `thing#${key}`)!.values;

  const DECIDES =
    "decides a hand-read alteration by its reading whatever Jev's chance, " +
    'leaves an unsure one to the bar, and counts both';
  it(DECIDES, () => {
    const { root, dataDir } = withHand([
      { thing: 'permit:201901010001', newStructure: 'yes' },
      { thing: 'permit:201901010002', newStructure: 'unsure' }
    ]);
    answer(root, dataDir, [0.1, 0.99]);
    const r = runThings(root, dataDir);
    expect(r.trace.unexplained).toEqual([]);
    expect(valuesOf(r, 'permit:201901010001')).toMatchObject({
      newStructureChance: '0.1',
      newStructure: 'yes',
      newStructureBy: 'hand-read'
    });
    expect(valuesOf(r, 'permit:201901010002')).toMatchObject({
      newStructureChance: '0.99',
      newStructure: table.bar === null ? 'no' : 'yes',
      newStructureBy: 'bar'
    });
    expect(r.counts.newStructure).toMatchObject({
      answered: 2,
      byHandRead: 1,
      byBar: 1,
      newByHandRead: 1,
      newAtBar: table.bar === null ? 0 : 1,
      handReadNotAsked: []
    });
  });

  it('decides a hand-read no over a high chance, and one with no answer by its reading', () => {
    const { root, dataDir } = withHand([
      { thing: 'permit:201901010001', newStructure: 'no' },
      { thing: 'permit:201901010002', newStructure: 'yes' }
    ]);
    answer(root, dataDir, [0.99]);
    const r = runThings(root, dataDir);
    expect(r.trace.unexplained).toEqual([]);
    expect(valuesOf(r, 'permit:201901010001')).toMatchObject({
      newStructureChance: '0.99',
      newStructure: 'no',
      newStructureBy: 'hand-read'
    });
    const unanswered = valuesOf(r, 'permit:201901010002');
    expect(unanswered.newStructureChance).toBeUndefined();
    expect(unanswered).toMatchObject({ newStructure: 'yes', newStructureBy: 'hand-read' });
    expect(r.counts.newStructure).toMatchObject({
      answered: 1,
      unanswered: 1,
      byHandRead: 2,
      byBar: 0,
      newByHandRead: 1,
      newAtBar: 0
    });
  });

  it('reports a hand-read permit that is not among the asked alterations', () => {
    const { root, dataDir } = withHand([
      { thing: 'permit:201901010001', newStructure: 'yes' },
      { thing: 'permit:299901010009', newStructure: 'no' },
      { thing: 'permit:299901010008', newStructure: 'unsure' }
    ]);
    const r = runThings(root, dataDir);
    expect(r.trace.unexplained).toEqual([]);
    expect(r.counts.newStructure.handReadNotAsked).toEqual([
      'permit:299901010008',
      'permit:299901010009'
    ]);
    expect(r.things.some((t) => t.values.newStructureBy === 'hand-read')).toBe(true);
  });
});
