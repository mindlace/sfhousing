import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim } from '../lib/claim';
import { claim, kase, linkClaim, lot, permit } from '../group/fixture';
import type { JevAnswer, JevReply } from '../group/jev';
import { readAnswers } from '../group/judgments';
import { buildIndex } from '../group/things';
import { repoRoot } from '../test/fixture';
import { gather } from './gather';
import { historyRepo } from './history-repo';
import { loadAllThings, loadThings } from './load';
import {
  chosenBar,
  leftOutFigures,
  NOT_HOMES_BARS,
  notHomesBars,
  notHomesHash,
  notHomesItems,
  notHomesState,
  notHomesWanted,
  readHandReadNotHomes,
  readNotHomes,
  unmatchedHandRead,
  zeroFiguresNotAsked,
  writeNotHomes,
  type HandReadFigure,
  type NotHomesBarRow,
  type NotHomesWanted
} from './not-homes';
import { readHistoryRules, type NotHomesTable } from './rules';

const table: NotHomesTable = readHistoryRules(repoRoot).notHomes;
const NEWCON = 'datasf-permits-newcon';
const CITED = 'datasf-permits-cited';
const A2 = 'hcd-apr-table-a2';
const DAY = '2026-12-14';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'not-homes-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const P1 = permit('201910073782');
const status = (source: string, figures: Record<string, number>, id: string, extra = {}): Claim =>
  claim(source, P1, 'status', { figures, id, day: '2019-05-01', ...extra });
const world = (claims: Claim[]) => {
  const index = buildIndex(claims, new Map());
  return { index, things: gather(claims) };
};
const wantedOf = (claims: Claim[], t: NotHomesTable = table): NotHomesWanted[] => {
  const { index, things } = world(claims);
  return notHomesWanted(index, things, t);
};
const twoFigures = (): Claim[] => [
  status(NEWCON, { proposedHomes: 120, stories: 9 }, 'c-newcon'),
  status(CITED, { proposedHomes: 120 }, 'c-cited'),
  claim(A2, P1, 'issued', { figures: { homes: 118 }, id: 'c-state', day: '2019-06-01' })
];

/** A reply answering question n with noul[n - 1]. */
function replyTo(w: NotHomesWanted, noul: number[]): Record<string, JevAnswer> {
  const answers: Record<string, unknown> = {};
  Object.keys(w.request.questions).forEach((name, i) => {
    answers[name] = { type: 'noul', noul: noul[i] };
  });
  const reply: JevReply = {
    model: w.request.model,
    answers,
    usage: { input_tokens: 1 }
  };
  return readAnswers(reply, w.request);
}

describe('notHomesWanted', () => {
  it('asks one request per thing with one question per distinct homes figure, worded from the table', () => {
    const [w] = wantedOf(twoFigures());
    expect(w.thing).toBe('permit:201910073782');
    expect(Object.keys(w.request.questions)).toEqual(['figure_1', 'figure_2']);
    const q1 = w.request.questions.figure_1 as { type: string; instructions: string };
    expect(q1.type).toBe('noul');
    expect(q1.instructions).toContain('120');
    expect(q1.instructions).toContain('`proposedHomes`');
    expect(q1.instructions).toContain(table.meanings.proposedHomes);
    expect(q1.instructions).toContain(`${CITED}, ${NEWCON}`);
    expect(q1.instructions).not.toContain('{value}');
    expect((w.request.questions.figure_2 as { instructions: string }).instructions).toContain(
      '118'
    );
    expect(w.asked[0]).toEqual({
      source: `${CITED}, ${NEWCON}`,
      figure: 'proposedHomes',
      value: 120,
      claims: ['c-cited', 'c-newcon']
    });
    expect(w.asked[0].claims).toHaveLength(2);
    expect(w.asked[1]).toMatchObject({ figure: 'homes', value: 118, claims: ['c-state'] });
    expect(w.request.model).toBe('jev-1.14.0');
    expect(w.hash).toBe(notHomesHash(w.request.state as never, w.request.questions, table));
  });

  it('asks the same of a permit whose use another source gives, and nothing of a new one', () => {
    const held = [
      ...twoFigures(),
      linkClaim(NEWCON, P1, lot('0001/001'), 'blklot', { id: 'c-lot' })
    ];
    const newer = permit('202001010001');
    const space = [
      claim('datasf-permits-use', P1, 'status', {
        id: 'c-use',
        field: 'proposed_use',
        figures: { existingStories: 2 },
        values: { proposedUse: 'apartments', description: 'erect 9 stories, 120 dwellings' }
      }),
      claim('datasf-permits-use', newer, 'status', {
        id: 'c-new',
        figures: { existingHomes: 2, proposedHomes: 2 }
      }),
      linkClaim('datasf-permits-use', newer, lot('0001/001'), 'blklot', { id: 'c-new-lot' })
    ];
    const hashes = (load: typeof loadThings, claims: Claim[]) => {
      const { index, things } = load(historyRepo(temp(), claims, { '0001/001': '0001001' }));
      return notHomesWanted(index, things, table).map((w) => [w.thing, w.hash]);
    };
    const before = hashes(loadThings, held);
    expect(before.map(([thing]) => thing)).toEqual(['permit:201910073782']);
    expect(hashes(loadThings, [...held, ...space])).toEqual(before);
    // With every claim read, the hash moves and the new permit is asked too.
    const all = hashes(loadAllThings, [...held, ...space]);
    expect(all.map(([thing]) => thing)).toEqual(['permit:201910073782', 'permit:202001010001']);
    expect(all[0]).not.toEqual(before[0]);
  });

  it('asks an unresolved thing with a homes figure too, and nothing of a thing with none', () => {
    const lonely = permit('201910073799');
    const wanted = wantedOf([
      claim('datasf-permits-demolition', lonely, 'status', {
        figures: { stories: 3 },
        id: 'c-none',
        day: '2019-01-01'
      }),
      claim(NEWCON, P1, 'status', { figures: { proposedHomes: 4 }, id: 'c-4', day: '2019-01-01' }),
      claim('datasf-permits-demolition', permit('201910073800'), 'status', {
        figures: { existingHomes: 2 },
        id: 'c-2',
        day: '2019-01-01'
      })
    ]);
    expect(wanted.map((w) => w.thing)).toEqual(['permit:201910073782', 'permit:201910073800']);
    expect(wanted[1].asked.map((a) => a.figure)).toEqual(['existingHomes']);
  });

  it('asks no figure of 0, counts them, and asks nothing of a thing whose homes figures are all 0', () => {
    const claims = [
      ...twoFigures(),
      status(NEWCON, { existingHomes: 0 }, 'c-zero'),
      claim(NEWCON, permit('201910073800'), 'status', {
        figures: { proposedHomes: 0, existingHomes: 0 },
        id: 'all-zero',
        day: '2019-01-01'
      })
    ];
    const { index, things } = world(claims);
    const wanted = notHomesWanted(index, things, table);
    expect(wanted.map((w) => w.thing)).toEqual(['permit:201910073782']);
    expect(wanted[0].asked.map((a) => a.value)).toEqual([120, 118]);
    expect(JSON.stringify(wanted[0].request.questions)).not.toContain('= `0`');
    expect(zeroFiguresNotAsked(things, table)).toBe(3);
  });

  it('shows Jev a smaller, earlier value with its day, and the kind the history gives the thing', () => {
    const claims = [
      claim(A2, P1, 'issued', { figures: { homes: 10 }, id: 'y1', day: '2015-06-01' }),
      claim(A2, P1, 'issued', { figures: { homes: 12 }, id: 'y2', day: '2017-06-01' }),
      claim(NEWCON, P1, 'status', {
        figures: { proposedHomes: 12 },
        id: 'c',
        day: '2017-01-01',
        values: { permitType: '1' }
      })
    ];
    const [w] = wantedOf(claims);
    const state = w.request.state as import('./not-homes').NotHomesState;
    expect(state.kind_in_history).toBe('building');
    expect(state.figure_values.homes).toEqual([
      { value: 10, claims: [{ source: A2, event: 'issued', when: { day: '2015-06-01' } }] },
      { value: 12, claims: [{ source: A2, event: 'issued', when: { day: '2017-06-01' } }] }
    ]);
    // The record view keeps only the 12; the 10 and its day are in the state and the question.
    expect(JSON.stringify(state.record.figures)).not.toContain('"homes":10');
    const n = w.asked.findIndex((a) => a.figure === 'homes' && a.value === 10) + 1;
    const q = (w.request.questions[`figure_${n}`] as { instructions: string }).instructions;
    expect(n).toBeGreaterThan(0);
    expect(q).toContain(`${A2} issued 2015-06-01 10`);
    expect(state.guide).toBe(table.guide);
    expect(table.guide).toContain('including those of 0, which are not asked');
    expect(q).not.toContain('`sources`, the sources that hold it');
  });

  it('shows the records a source ties to the thing', () => {
    const c = kase('2015-000453PRJ');
    const claims = [
      ...twoFigures(),
      claim('datasf-planning-projects', c, 'status', {
        figures: { proposedHomes: 120 },
        values: { description: 'A new building of 120 homes' },
        id: 'c-case',
        day: '2018-01-01'
      }),
      linkClaim('datasf-planning-projects', c, P1, 'building_permits', { id: 'c-link' })
    ];
    const { index, things } = world(claims);
    const state = notHomesState(index, things.get('permit:201910073782')!, table);
    expect(state.record.id).toBe('201910073782');
    expect(state.with.map((t) => [t.id, t.tie])).toEqual([['2015-000453PRJ', 'named-by']]);
    expect(state.with[0].descriptions.map((d) => d.text)).toEqual(['A new building of 120 homes']);
    const w = wantedOf(claims).find((x) => x.thing === 'permit:201910073782')!;
    expect(w.request.state).toEqual(state);
  });

  it('does not change the hash for a value no allow-list reads', () => {
    const before = wantedOf(twoFigures())[0].hash;
    const more = twoFigures();
    more[0] = status(NEWCON, { proposedHomes: 120, stories: 9 }, 'c-newcon', {
      values: { somethingNobodyReads: 'x' }
    });
    expect(wantedOf(more)[0].hash).toBe(before);
    const changed = twoFigures();
    changed[0] = status(NEWCON, { proposedHomes: 120, stories: 9 }, 'c-newcon', {
      values: { description: 'Hotel, 120 rooms' }
    });
    expect(wantedOf(changed)[0].hash).not.toBe(before);
  });

  it('names no person: the request holds descriptions, days, figures and sites only', () => {
    const [w] = wantedOf([
      status(NEWCON, { proposedHomes: 3 }, 'c', {
        values: { description: 'Three homes', applicant: 'A Person', owner: 'An Owner' }
      })
    ]);
    const text = JSON.stringify(w.request);
    expect(text).not.toContain('A Person');
    expect(text).not.toContain('An Owner');
    expect(text).toContain('Three homes');
  });
});

describe('notHomesItems and the stored answers', () => {
  it('makes one item per question and reads and writes them by state hash', () => {
    const [w] = wantedOf(twoFigures());
    const answers = replyTo(w, [0.97, 0.02]);
    const items = notHomesItems(w, answers, table, DAY, false);
    expect(items.map((i) => i.id)).toEqual([
      `not-homes#${w.hash.slice(0, 16)}:1`,
      `not-homes#${w.hash.slice(0, 16)}:2`
    ]);
    expect(items[1]).toMatchObject({
      origin: 'derived',
      about: { type: 'permit', id: '201910073782' },
      event: 'judgment',
      when: { day: DAY },
      figures: { dwellings: 0.02, value: 118 },
      values: {
        state: w.hash,
        model: 'jev-1.14.0',
        version: '2',
        source: A2,
        figure: 'homes'
      },
      rule: { id: 'history/not-homes', version: 2 },
      from: ['c-state']
    });
    expect(items[0].from).toEqual(['c-cited', 'c-newcon']);
    expect(items[0].values.long).toBeUndefined();
    expect(notHomesItems(w, answers, table, DAY, true)[0].values.long).toBe('true');

    const dir = temp();
    writeNotHomes(dir, items);
    const back = readNotHomes(dir);
    expect([...back.keys()]).toEqual([w.hash]);
    expect(back.get(w.hash)).toEqual(items);
    expect(readNotHomes(temp()).size).toBe(0);
  });
});

describe('leftOutFigures', () => {
  const setup = () => {
    const [w] = wantedOf(twoFigures());
    const items = notHomesItems(w, replyTo(w, [0.97, 0.05]), table, DAY, false);
    return { w, answers: new Map([[w.hash, items]]) };
  };

  it('leaves nothing out while the bar is null', () => {
    const { w, answers } = setup();
    const r = leftOutFigures([w], answers, { ...table, bar: null });
    expect(r.leftOut.size).toBe(0);
    expect(r).toMatchObject({ asked: 1, notAsked: 0 });
  });

  it('leaves out the figure of a claim at or below 1 - bar, and counts a thing with no answer not asked', () => {
    const { w, answers } = setup();
    const r = leftOutFigures([w], answers, { ...table, bar: 0.95 });
    expect([...r.leftOut]).toEqual([['c-state', new Set(['homes'])]]);
    expect(leftOutFigures([w], answers, { ...table, bar: 0.96 }).leftOut.size).toBe(0);
    expect(leftOutFigures([w], answers, { ...table, bar: 0.9 }).leftOut.size).toBe(1);
    // 0.05 is equal to 1 - 0.95: left out; above 1 - 0.96 it is kept; 0.97 is never left out.
    const none = leftOutFigures([w], new Map(), { ...table, bar: 0.95 });
    expect(none).toMatchObject({ asked: 0, notAsked: 1 });
    expect(none.leftOut.size).toBe(0);
  });

  it('leaves out one figure of a claim that gives two, by their own answers', () => {
    const claims = [status(NEWCON, { proposedHomes: 5540, existingHomes: 2540 }, 'c-both')];
    const [w] = wantedOf(claims);
    const items = notHomesItems(w, replyTo(w, [0.9, 0.01]), table, DAY, false);
    const r = leftOutFigures([w], new Map([[w.hash, items]]), { ...table, bar: 0.95 });
    expect([...r.leftOut]).toEqual([['c-both', new Set(['proposedHomes'])]]);
  });
});

const row = (bar: number, handHomesLeftOut: number): NotHomesBarRow => ({
  bar,
  leftOut: 0,
  handHomesLeftOut,
  handNotHomesLeftOut: 0,
  handNotHomesKept: 0
});

describe('the bars', () => {
  it('chooses the lowest bar at which no hand-read homes figure is left out', () => {
    expect(chosenBar([row(0.8, 1), row(0.85, 0), row(0.9, 0), row(0.95, 0)])).toBe(0.85);
    expect(chosenBar([row(0.8, 1), row(0.85, 1), row(0.9, 1), row(0.95, 1)])).toBeNull();
  });

  it('counts, at each bar, what is left out and how the hand-read figures fare', () => {
    const [w] = wantedOf(twoFigures());
    // figure_1 (120) answered 0.12, figure_2 (118) answered 0.03.
    const answers = new Map([
      [w.hash, notHomesItems(w, replyTo(w, [0.12, 0.03]), table, DAY, false)]
    ]);
    const hand = (value: number, reading: HandReadFigure['reading']): HandReadFigure => ({
      thing: w.thing,
      source: value === 120 ? `${CITED}, ${NEWCON}` : A2,
      figure: value === 120 ? 'proposedHomes' : 'homes',
      value,
      reading,
      why: 'read',
      band: 'x'
    });
    const rows = notHomesBars([hand(120, 'homes'), hand(118, 'not-homes')], answers, [w]);
    // The sources are matched as a set, in any order.
    const reordered = { ...hand(120, 'homes'), source: `${NEWCON},${CITED}` };
    expect(notHomesBars([reordered], answers, [w])[0].handHomesLeftOut).toBe(1);
    expect(rows.map((r) => r.bar)).toEqual(NOT_HOMES_BARS);
    const at = (bar: number) => rows.find((r) => r.bar === bar)!;
    expect(at(0.8)).toEqual({
      bar: 0.8,
      leftOut: 2,
      handHomesLeftOut: 1,
      handNotHomesLeftOut: 1,
      handNotHomesKept: 0
    });
    expect(at(0.85)).toMatchObject({ leftOut: 2, handHomesLeftOut: 1 });
    // 0.12 is above 1 - 0.9, so at 0.9 only the 0.03 answer is left out.
    expect(at(0.9)).toEqual({
      bar: 0.9,
      leftOut: 1,
      handHomesLeftOut: 0,
      handNotHomesLeftOut: 1,
      handNotHomesKept: 0
    });
    expect(at(0.95)).toMatchObject({ leftOut: 1, handHomesLeftOut: 0 });
    expect(chosenBar(rows)).toBe(0.9);
  });

  it('counts a hand-read figure that matches no answer unmatched, never kept', () => {
    const [w] = wantedOf(twoFigures());
    const answers = new Map([
      [w.hash, notHomesItems(w, replyTo(w, [0.9, 0.9]), table, DAY, false)]
    ]);
    const miss = (over: Partial<HandReadFigure>): HandReadFigure => ({
      thing: w.thing,
      source: A2,
      figure: 'homes',
      value: 118,
      reading: 'not-homes',
      why: 'read',
      band: 'x',
      ...over
    });
    const cases = [
      miss({}),
      miss({ value: 119 }),
      miss({ source: NEWCON }),
      miss({ thing: 'permit:9' })
    ];
    expect(unmatchedHandRead(cases, answers, [w]).map((c) => [c.thing, c.value, c.source])).toEqual(
      [
        [w.thing, 119, A2],
        [w.thing, 118, NEWCON],
        ['permit:9', 118, A2]
      ]
    );
    const rows = notHomesBars(cases, answers, [w]);
    // Only the one matched figure is counted at all.
    expect(rows.every((r) => r.handNotHomesKept === 1 && r.handNotHomesLeftOut === 0)).toBe(true);
    expect(unmatchedHandRead(cases, new Map(), [w])).toHaveLength(4);
  });

  it('reads the hand-read figures, none when the file is absent', () => {
    const root = temp();
    expect(readHandReadNotHomes(root)).toEqual([]);
    mkdirSync(join(root, 'reference/known'), { recursive: true });
    const entry = {
      thing: 'permit:1',
      source: A2,
      figure: 'homes',
      value: 5540,
      reading: 'not-homes',
      why: 'a two-family dwelling',
      band: 'two-keyed'
    };
    writeFileSync(
      join(root, 'reference/known/not-homes.json'),
      JSON.stringify({ figures: [entry] })
    );
    expect(readHandReadNotHomes(root)).toEqual([entry]);
  });
});
