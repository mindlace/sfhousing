// The density bonus's law file, its room and the Local Program finding (bonus-fit spec, the room
// and the Local Program).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseBonusLaw, type BonusLawFile } from '../../enrichment/bonus-law-schema';
import {
  BONUS_SIZE_EDGES,
  FIXTURE_TAKE_UP_LABEL,
  RESEARCH_NOTE,
  UNMODELLED_TRANSIT_RULES,
  basePrototypeId,
  bonusDiagnostics,
  bonusProblems,
  bonusRecords,
  bonusReport,
  fitBonus,
  fiveYearShares,
  localProgramGain,
  mergeBands,
  recordYears,
  roomOf,
  stacksOf,
  storyRoomOf,
  takeUpOf,
  type BonusRecord
} from '../../lib/fzp-cal/bonus';
import { optionTableOf } from '../../../src/lib/data/option-table';
import type { ScenarioParcels } from '../../../src/lib/data/scenario-codec';
import type { BonusModel, Option } from '../../../src/lib/sim/choice/types';
import type { CalInput, CalOutput } from '../../lib/fzp-cal/calibrate';
import { FIXTURE_CAL, LIVE_CAL } from '../../lib/fzp-cal/config';
import type { ChoiceRecord } from '../../lib/fzp-cal/choice-fit';
import { isoToDay } from '../../project-records/multiphase';
import { CalibrationError } from '../../lib/fzp-cal/types';
import { parseCalibration } from '../../../src/lib/timelapse/model';

const BONUS_LAW_PATH = resolve(__dirname, '../../enrichment/bonus-law.json');
const FIXTURE_CALIBRATION_PATH = resolve(
  __dirname,
  '../../../e2e/fixtures/data/fixture-0/scenarios/fzp/calibration.json'
);

const ROWS = {
  A: { base: { stories: 5, homes: 45 }, bonus: { stories: 7, homes: 60 } },
  B: { base: { stories: 8, homes: 130 }, bonus: { stories: 11, homes: 172 } },
  C: { base: { stories: 13, homes: 227 }, bonus: { stories: 18, homes: 301 } },
  D: { base: { stories: 24, homes: 341 }, bonus: { stories: 32, homes: 452 } },
  E: { base: { stories: 4, homes: 13 }, bonus: { stories: 6, homes: 20 } }
};

function law(over: Partial<BonusLawFile> = {}): BonusLawFile {
  return {
    schema: 1,
    controller: {
      label: 'Controller, Inclusionary Housing: Triennial Review of Economic Feasibility, 2026',
      url: 'https://example.org/controller.pdf',
      page: 11,
      retrieved: '2026-11-27',
      prototypes: structuredClone(ROWS)
    },
    ...over
  };
}

function statute(share: number): NonNullable<BonusLawFile['statute']> {
  return {
    section: 'California Government Code §65915(f)(3)(D)(i)',
    effective: '2026-01-01',
    url: 'https://example.org/statute',
    retrieved: '2026-11-27',
    quote: 'A quoted sentence.',
    allAffordableShare: share
  };
}

function lp(
  finding: NonNullable<BonusLawFile['localProgram']>['finding']
): NonNullable<BonusLawFile['localProgram']> {
  return {
    section: 'SF Planning Code Sec. 206.10',
    url: 'https://example.org/ordinance',
    retrieved: '2026-11-27',
    quote: 'A quoted sentence.',
    finding
  };
}

function lawWithBonusStories(id: keyof typeof ROWS, stories: number): unknown {
  const l = law();
  l.controller.prototypes[id].bonus.stories = stories;
  return JSON.parse(JSON.stringify(l));
}

const STORY_ROOM = { A: 0.4, B: 0.375, C: 0.384615, D: 0.333333, E: 0.5 };

function lawWithBonusHomes(id: keyof typeof ROWS, homes: number): unknown {
  const l = law();
  l.controller.prototypes[id].bonus.homes = homes;
  return JSON.parse(JSON.stringify(l));
}

describe('bonus law', () => {
  it('room: the five market rooms from bonus-law.json', () => {
    const file = parseBonusLaw(JSON.parse(readFileSync(BONUS_LAW_PATH, 'utf8')));
    expect(roomOf(file).room.market).toEqual({
      A: 0.333333,
      B: 0.323077,
      C: 0.325991,
      D: 0.325513,
      E: 0.538462
    });
  });

  it('story room: the five story rooms from bonus-law.json, tier 1 from the Controller', () => {
    const file = parseBonusLaw(JSON.parse(readFileSync(BONUS_LAW_PATH, 'utf8')));
    const s = storyRoomOf(file);
    expect(s.storyRoom).toEqual(STORY_ROOM);
    expect(s.provenance.tier).toBe(1);
    expect(s.provenance.sources).toEqual([
      { label: file.controller.label, url: file.controller.url }
    ]);
    expect(s.provenance.method).toContain(`page ${file.controller.page}`);
    expect(s.provenance.method).toMatch(/bonus stories over base stories, less 1/);
    expect(s.provenance.method).toMatch(/both cohorts/);
    expect(s.provenance.method).toMatch(/statute's general rule gives no story count/);
  });

  it('schema: bonus stories below base stories fail', () => {
    // A: base 5 stories, bonus 4
    expect(() => parseBonusLaw(lawWithBonusStories('A', 4))).toThrow(CalibrationError);
    expect(() => parseBonusLaw(lawWithBonusStories('A', 4))).toThrow(/bonus-law: .*A/s);
  });

  it('schema: a valid file parses', () => {
    expect(parseBonusLaw(JSON.parse(JSON.stringify(law({ statute: statute(0.8) }))))).toEqual(
      law({ statute: statute(0.8) })
    );
  });

  it('schema: bonus homes below base homes fail', () => {
    // A: base 45 homes, bonus 44
    expect(() => parseBonusLaw(lawWithBonusHomes('A', 44))).toThrow(CalibrationError);
    expect(() => parseBonusLaw(lawWithBonusHomes('A', 44))).toThrow(/bonus-law: .*A/s);
  });

  it('schema: a room above 4 fails', () => {
    expect(() => parseBonusLaw(lawWithBonusHomes('A', 226))).toThrow(CalibrationError);
  });

  it('schema: a missing prototype and an extra key fail', () => {
    const missing = JSON.parse(JSON.stringify(law()));
    delete missing.controller.prototypes.E;
    expect(() => parseBonusLaw(missing)).toThrow(CalibrationError);
    expect(() => parseBonusLaw({ ...law(), extra: 1 })).toThrow(CalibrationError);
  });

  it('schema: a share of 0 fails', () => {
    expect(() => parseBonusLaw(law({ statute: statute(0) }))).toThrow(CalibrationError);
  });

  it('schema: the shipped file holds the near-transit rule, its definition and interval 20', () => {
    const s = parseBonusLaw(JSON.parse(readFileSync(BONUS_LAW_PATH, 'utf8'))).statute!;
    expect(s.nearTransitStories).toBe(3);
    expect(s.majorStopBusIntervalMinutes).toBe(20);
    expect(s.nearTransitRules!.map((r) => r.section)).toEqual([
      'Government Code §65915(f)(3)(D)(ii)',
      'Government Code §65915(d)(2)(D)'
    ]);
    expect(s.nearTransitRules![0].quote).toContain(
      'shall not impose any maximum controls on density'
    );
    expect(s.nearTransitRules![1].quote).toContain(
      'height increase of up to three additional stories, or 33 feet'
    );
    expect(s.majorTransitStop!.map((d) => d.section)).toEqual([
      'Government Code §65915(o)(3)',
      'Government Code §65915(o)(5)',
      'Public Resources Code §21155(b)',
      'Public Resources Code §21064.3'
    ]);
    for (const d of s.majorTransitStop!) {
      expect(d.url.startsWith('https://leginfo.legislature.ca.gov/')).toBe(true);
      expect(d.retrieved).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect(s.majorTransitStop![3].quote).toContain('20 minutes');
  });

  it('schema: a statute block with nearTransitStories and no majorStopBusIntervalMinutes fails', () => {
    const raw = JSON.parse(readFileSync(BONUS_LAW_PATH, 'utf8'));
    delete raw.statute.majorStopBusIntervalMinutes;
    expect(() => parseBonusLaw(raw)).toThrow(/majorStopBusIntervalMinutes/);
  });

  it('schema: a statute block with no near-transit field parses', () => {
    const raw = JSON.parse(readFileSync(BONUS_LAW_PATH, 'utf8'));
    for (const k of [
      'nearTransitRules',
      'nearTransitStories',
      'majorTransitStop',
      'majorStopBusIntervalMinutes'
    ])
      delete raw.statute[k];
    expect(parseBonusLaw(raw).statute!.nearTransitStories).toBeUndefined();
  });

  it('schema: a statute block holding some of the four near-transit fields fails', () => {
    const raw = JSON.parse(readFileSync(BONUS_LAW_PATH, 'utf8'));
    delete raw.statute.nearTransitStories;
    expect(() => parseBonusLaw(raw)).toThrow(/nearTransitStories/);
  });

  it('affordable room: a statute share of 0.8 gives 0.8 for every prototype', () => {
    const r = roomOf(law({ statute: statute(0.8) }));
    expect(r.room.affordable).toEqual({ A: 0.8, B: 0.8, C: 0.8, D: 0.8, E: 0.8 });
    expect(r.provenance.tier).toBe(1);
  });

  it('affordable room: a share below a market room keeps the market room', () => {
    const r = roomOf(law({ statute: statute(0.4) }));
    expect(r.room.affordable).toEqual({ A: 0.4, B: 0.4, C: 0.4, D: 0.4, E: 0.538462 });
  });

  it('affordable room: no statute read equals the market room at tier 4', () => {
    const r = roomOf(law({ statute: undefined }));
    expect(r.room.affordable).toEqual(r.room.market);
    expect(r.provenance.tier).toBe(4);
    expect(r.provenance.label).toMatch(/invented/);
  });

  it('stacks: alternatives gives false at tier 1', () => {
    expect(stacksOf(law({ localProgram: lp('alternatives') }))).toMatchObject({
      stacks: false,
      provenance: { tier: 1 }
    });
  });

  it('stacks: bars gives false at tier 1', () => {
    expect(stacksOf(law({ localProgram: lp('bars') }))).toMatchObject({
      stacks: false,
      provenance: { tier: 1 }
    });
  });

  it('stacks: both gives true at tier 1', () => {
    const s = stacksOf(law({ localProgram: lp('both') }));
    expect(s).toMatchObject({ stacks: true, provenance: { tier: 1 } });
    expect(s.provenance.method).toContain('A quoted sentence.');
  });

  it('stacks: no finding gives false at tier 3 citing the research note', () => {
    const s = stacksOf(law({ localProgram: undefined }));
    expect(s).toMatchObject({ stacks: false, provenance: { tier: 3 } });
    expect(s.provenance.method).toContain(RESEARCH_NOTE);
  });
});

const ASOF = isoToDay('2026-09-30');
const YEARS: [number, number] = [2017, 2026];

function rec(over: Partial<BonusRecord>): BonusRecord {
  return {
    size: 5,
    limit: 4,
    stories: 4,
    over: false,
    counted: true,
    cohort: 'market',
    year: 2020,
    ...over
  };
}

function choiceRec(over: Partial<ChoiceRecord>): ChoiceRecord {
  return {
    options: [
      { type: 'V', form: 'walkup', stories: 4, homes: 5, plates: 1 },
      { type: 'V', form: 'podium', stories: 7, homes: 20, plates: 1 }
    ],
    locationValue: 1,
    limit: 4,
    stories: 4,
    existing: 1,
    cap: null,
    year: 2020,
    ...over
  };
}

function tenWithThreeOver(): BonusRecord[] {
  return [...Array(7)].map(() => rec({})).concat([...Array(3)].map(() => rec({ over: true })));
}

function mixed(market: number, affordable: number): BonusRecord[] {
  return [
    ...[...Array(market)].map(() => rec({})),
    ...[...Array(affordable)].map(() => rec({ cohort: 'affordable' }))
  ];
}

function mixedOver(m: number, mOver: number, a: number, aOver: number): BonusRecord[] {
  const make = (n: number, over: number, cohort: BonusRecord['cohort']): BonusRecord[] =>
    [...Array(n)].map((_, i) => rec({ cohort, over: i < over }));
  return [...make(m, mOver, 'market'), ...make(a, aOver, 'affordable')];
}

describe('take-up from the records', () => {
  it('ten records in a band, three over their limit, give 0.3', () => {
    expect(takeUpOf(tenWithThreeOver(), 2, YEARS).takeUp.market).toEqual({
      upTo: [999999],
      share: [0.3]
    });
  });
  it('a record at exactly its limit is not over', () => {
    expect(bonusRecords([choiceRec({ limit: 4, stories: 4 })], ASOF)[0].over).toBe(false);
    expect(bonusRecords([choiceRec({ limit: 4, stories: 5 })], ASOF)[0].over).toBe(true);
  });
  it('size is the most homes at or below the limit after the cap', () => {
    expect(bonusRecords([choiceRec({ limit: 4 })], ASOF)[0].size).toBe(5);
  });
  it('merging: a band under the minimum joins the band below', () => {
    expect(mergeBands([5, 1, 5], BONUS_SIZE_EDGES, 3)).toEqual([
      { upTo: 49, bands: [0, 1] },
      { upTo: 999999, bands: [2] }
    ]);
  });
  it('merging: the first band joins the one above', () => {
    expect(mergeBands([1, 5, 5], BONUS_SIZE_EDGES, 3)).toEqual([
      { upTo: 49, bands: [0, 1] },
      { upTo: 999999, bands: [2] }
    ]);
  });
  it('affordable takes the market bands with too few records', () => {
    const f = takeUpOf(mixed(10, 1), 2, YEARS);
    expect(f.takeUp.affordable).toEqual(f.takeUp.market);
    expect(f.affordableFromMarket).toBe(true);
    expect(f.provenance.method).toMatch(/affordable cohort takes the market/);
  });
  it('affordable has its own bands with enough records', () => {
    const f = takeUpOf(mixedOver(10, 3, 4, 1), 2, YEARS);
    expect(f.takeUp.affordable).toEqual({ upTo: [999999], share: [0.25] });
    expect(f.affordableFromMarket).toBe(false);
  });
  it('window: a record first recorded before the ten record years is left out', () => {
    expect(recordYears(ASOF)).toEqual([2017, 2026]);
    expect(bonusRecords([choiceRec({ year: 2015 })], ASOF)).toHaveLength(0);
    expect(bonusRecords([choiceRec({ year: 2017 })], ASOF)).toHaveLength(1);
  });
  it('a record on a lot with no option above its limit counts toward no band and no share', () => {
    const r = bonusRecords([choiceRec({ limit: 7 })], ASOF)[0];
    expect(r.counted).toBe(false);
    const f = takeUpOf([...tenWithThreeOver(), { ...r, over: true }], 2, YEARS);
    expect(f.bands.market.reduce((a, b) => a + b.n, 0)).toBe(10);
    expect(f.takeUp.market.share).toEqual([0.3]);
  });
  it('a lot whose only gaining options are above its limit counts toward nothing', () => {
    expect(bonusRecords([choiceRec({ limit: 4, existing: 5 })], ASOF)[0].counted).toBe(false);
  });
  it('a record with base stories 0 is left out', () => {
    expect(bonusRecords([choiceRec({ limit: 0, stories: 3 })], ASOF)).toHaveLength(0);
  });
  it('a band where every record is over has share 1', () => {
    const rs = [...Array(4)].map(() => rec({ over: true }));
    expect(takeUpOf(rs, 2, YEARS).takeUp.market.share).toEqual([1]);
  });
  it('no affordable record at all: the market bands, no NaN', () => {
    const f = takeUpOf(mixed(10, 0), 2, YEARS);
    expect(f.affordableFromMarket).toBe(true);
    expect(f.takeUp.affordable.share.every(Number.isFinite)).toBe(true);
  });
  it('no counted record: one band at 0, tier 4', () => {
    const f = takeUpOf([], 2, YEARS);
    expect(f.takeUp.market).toEqual({ upTo: [999999], share: [0] });
    expect(f.provenance.tier).toBe(4);
    expect(f.provenance.label).toMatch(/invented/);
  });
  it('no market record but enough affordable ones: market 0, affordable its own bands', () => {
    const f = takeUpOf(mixedOver(0, 0, 4, 1), 2, YEARS);
    expect(f.takeUp.market).toEqual({ upTo: [999999], share: [0] });
    expect(f.takeUp.affordable).toEqual({ upTo: [999999], share: [0.25] });
    expect(f.affordableFromMarket).toBe(false);
    expect(f.provenance.tier).toBe(4);
    expect(f.provenance.label).toMatch(/invented: no records/);
    expect(f.provenance.method).toMatch(/affordable: up to 999999 1 of 4/);
    expect(f.provenance.method).not.toMatch(/takes the same band/);
  });
  it('records in all three bands: a thin band merges, the provenance is tier 0', () => {
    const at = (size: number, n: number, over: number): BonusRecord[] =>
      [...Array(n)].map((_, i) => rec({ size, over: i < over }));
    const f = takeUpOf([...at(5, 4, 1), ...at(30, 1, 1), ...at(100, 3, 1)], 2, YEARS);
    expect(f.bands.market.map((b) => b.upTo)).toEqual([49, 999999]);
    expect(f.takeUp.market).toEqual({ upTo: [49, 999999], share: [0.4, 0.333333] });
    expect(f.provenance).toMatchObject({
      tier: 0,
      n: 8,
      window: ['2017-01-01', '2026-12-31']
    });
  });
  it('a dataset date near 2015 clips the window at 2015', () => {
    const early = isoToDay('2018-06-30');
    expect(recordYears(early)).toEqual([2015, 2018]);
    expect(bonusRecords([choiceRec({ year: 2014 })], early)).toHaveLength(0);
    expect(bonusRecords([choiceRec({ year: 2015 })], early)).toHaveLength(1);
  });
});

const committedLawJson: unknown = JSON.parse(readFileSync(BONUS_LAW_PATH, 'utf8'));
const committedLaw = parseBonusLaw(committedLawJson);
const liveInput = {
  asOf: ASOF,
  parcels: { rows: 0 },
  options: { rows: 0 }
} as unknown as CalInput;
const outWith = (bonus: BonusModel | undefined): CalOutput =>
  ({ calibration: { bonus } }) as unknown as CalOutput;

function liveModel(): BonusModel {
  const m = fitBonus(committedLawJson, liveInput, FIXTURE_CAL, [])!;
  return {
    ...structuredClone(m),
    takeUp: {
      market: { upTo: [9, 999999], share: [0.2, 0.4] },
      affordable: { upTo: [999999], share: [0.5] }
    },
    provenance: {
      ...m.provenance,
      takeUp: { ...m.provenance.takeUp, tier: 0, label: 'SF permits: take-up' }
    }
  };
}

describe('fitBonus and bonusProblems', () => {
  it('fitBonus(undefined, …) returns undefined', () => {
    expect(fitBonus(undefined, liveInput, LIVE_CAL, [])).toBeUndefined();
  });
  it("the fixture's model has take-up 0 in one band for both cohorts", () => {
    const m = fitBonus(committedLawJson, liveInput, FIXTURE_CAL, [])!;
    expect(m.takeUp).toEqual({
      market: { upTo: [999999], share: [0] },
      affordable: { upTo: [999999], share: [0] }
    });
    expect(m.provenance.takeUp.label).toBe(FIXTURE_TAKE_UP_LABEL);
    expect(m.provenance.takeUp.tier).toBe(4);
    expect(m.room).toEqual(roomOf(committedLaw).room);
    expect(m.storyRoom).toEqual(STORY_ROOM);
    expect(m.provenance.storyRoom).toEqual(storyRoomOf(committedLaw).provenance);
    expect(m.localProgramStacks).toBe(stacksOf(committedLaw).stacks);
    expect(bonusProblems(outWith(m))).toEqual([]);
  });
  it('a live model from records is inside B1 and passes bonusProblems', () => {
    const recs = [
      ...[...Array(3)].map(() => choiceRec({ stories: 7 })),
      ...[...Array(3)].map(() => choiceRec({ stories: 4 }))
    ];
    const m = fitBonus(committedLawJson, liveInput, LIVE_CAL, recs)!;
    expect(m.provenance.takeUp.tier).toBe(0);
    expect(m.takeUp.market.share).toEqual([0.5]);
    expect(m.storyRoom).toEqual(STORY_ROOM);
    expect(m.provenance.storyRoom.tier).toBe(1);
    expect(bonusProblems(outWith(m))).toEqual([]);
  });
  it('bonusProblems: a room above 4, a share above 1, edges not ending 999999', () => {
    const m = liveModel();
    const room = structuredClone(m);
    room.room.market.A = 4.5;
    expect(bonusProblems(outWith(room))).toHaveLength(1);
    const share = structuredClone(m);
    share.takeUp.market.share = [0.2, 1.2];
    expect(bonusProblems(outWith(share))).toHaveLength(1);
    const edges = structuredClone(m);
    edges.takeUp.market.upTo = [9, 49];
    expect(bonusProblems(outWith(edges))).toHaveLength(1);
  });
  it('bonusProblems: a story room below 0 or above 4', () => {
    for (const v of [-0.1, 4.1]) {
      const m = liveModel();
      m.storyRoom.D = v;
      expect(bonusProblems(outWith(m))).toEqual([expect.stringMatching(/story room.*D/)]);
    }
  });
  it('bonusProblems: unequal lengths and edges not rising', () => {
    const m = liveModel();
    m.takeUp.market.share = [0.2];
    expect(bonusProblems(outWith(m))).toHaveLength(1);
    const n = liveModel();
    n.takeUp.market.upTo = [999999, 999999];
    expect(bonusProblems(outWith(n))).toHaveLength(1);
  });
  it('bonusProblems: a live take-up with no band above 0', () => {
    const m = liveModel();
    m.takeUp.market.share = [0, 0];
    expect(bonusProblems(outWith(m))).toEqual([expect.stringMatching(/no band above 0/)]);
  });
  it('bonusProblems: no bonus, no problem', () => {
    expect(bonusProblems(outWith(undefined))).toEqual([]);
    expect(bonusProblems({} as CalOutput)).toEqual([]);
  });
});

const NO_CAP = 0xffff;

function lots(
  rows: { lp: 0 | 1; base: number; envelope: number; options: Option[] }[]
): Pick<
  ScenarioParcels,
  'count' | 'localProgram' | 'baseStories' | 'envelopeStories' | 'baseCap' | 'existingUnits'
> {
  return {
    count: rows.length,
    localProgram: Uint8Array.from(rows.map((r) => r.lp)),
    baseStories: Uint8Array.from(rows.map((r) => r.base)),
    envelopeStories: Uint8Array.from(rows.map((r) => r.envelope)),
    baseCap: Uint16Array.from(rows.map(() => NO_CAP)),
    existingUnits: Uint16Array.from(rows.map(() => 0))
  };
}

// lot 0: base 4 stories 13 homes (E, room 0.538462 -> cap 20), envelope 6 stories 18 homes
// lot 1: same base, envelope 8 stories 40 homes; lot 2: not Local Program
const LOT_ROWS: { lp: 0 | 1; base: number; envelope: number; options: Option[] }[] = [
  {
    lp: 1,
    base: 4,
    envelope: 6,
    options: [
      { type: 'V', form: 'walkup', stories: 4, homes: 13, plates: 1 },
      { type: 'V', form: 'podium', stories: 6, homes: 18, plates: 1 }
    ]
  },
  {
    lp: 1,
    base: 4,
    envelope: 8,
    options: [
      { type: 'V', form: 'walkup', stories: 4, homes: 13, plates: 1 },
      { type: 'III', form: 'midrise', stories: 8, homes: 40, plates: 1 }
    ]
  },
  {
    lp: 0,
    base: 4,
    envelope: 6,
    options: [
      { type: 'V', form: 'walkup', stories: 4, homes: 13, plates: 1 },
      { type: 'V', form: 'podium', stories: 6, homes: 18, plates: 1 }
    ]
  }
];
const threeLots = lots(LOT_ROWS);
const table = optionTableOf(
  'bonus-fit',
  LOT_ROWS.map((r) => ({ options: r.options, locationValue: 1 }))
);
const room = roomOf(committedLaw).room.market;
const liveInputWithParcels = {
  asOf: ASOF,
  parcels: threeLots,
  options: table
} as unknown as CalInput;
const choiceRecsWithSomeOver: ChoiceRecord[] = [
  ...[...Array(3)].map(() => choiceRec({ stories: 7, year: 2016 })),
  ...[...Array(3)].map(() => choiceRec({ stories: 4, year: 2021 }))
];

describe('bonus diagnostics and the report', () => {
  it('basePrototypeId: E, A, B, C to the C anchor, D above', () => {
    expect(basePrototypeId('V', 24, 4)).toBe('E');
    expect(basePrototypeId('V', 25, 5)).toBe('A');
    expect(basePrototypeId('III', 100, 8)).toBe('B');
    expect(basePrototypeId('I', 200, 13)).toBe('C');
    expect(basePrototypeId('I', 300, 14)).toBe('D');
  });
  it('localProgramGain counts a Local Program lot whose bonus cap beats its envelope', () => {
    expect(localProgramGain(threeLots, table, room)).toBe(1);
  });
  it('localProgramGain skips a Local Program lot with no option gaining a home at its base', () => {
    // lot 0: not Local Program; its last option (6 stories 18 homes, E -> 28) would beat lot 1's
    // envelope (18) if lot 1, with nothing at 3 stories, read it without the -1 guard
    const rows = [LOT_ROWS[2], { ...LOT_ROWS[0], base: 3 }];
    const t = optionTableOf(
      'bonus-fit',
      rows.map((r) => ({ options: r.options, locationValue: 1 }))
    );
    expect(localProgramGain(lots(rows), t, room)).toBe(0);
  });
  it('fiveYearShares bands by the first record year', () => {
    const recordsIn2016And2021 = [
      rec({ year: 2016, over: true }),
      rec({ year: 2021 }),
      rec({ year: 2021, over: true })
    ];
    const bands = fiveYearShares(recordsIn2016And2021);
    expect(bands.map((b) => [b.from, b.to])).toEqual([
      [2015, 2019],
      [2020, 2024]
    ]);
    expect(bands[1]).toEqual({ from: 2020, to: 2024, n: 2, over: 1, share: 0.5 });
  });
  it('the report hook on the model fitBonus returned: counts, quote, five-year shares, lots', () => {
    const m = fitBonus(committedLawJson, liveInputWithParcels, LIVE_CAL, choiceRecsWithSomeOver)!;
    const d = bonusDiagnostics(m)!;
    const lines = bonusReport(outWith(m));
    const text = lines.join('\n');
    expect(lines.some((l) => l.startsWith('#'))).toBe(false);
    expect(text).toContain(`| ${d.bands.market[0].upTo} | ${d.bands.market[0].n} |`);
    expect(text).toContain(committedLaw.localProgram?.quote ?? RESEARCH_NOTE);
    expect(text).toContain(`${d.fiveYears[0].from}–${d.fiveYears[0].to}`);
    expect(text).toContain(`Local Program lots where the bonus allows more: ${d.localProgramGain}`);
    expect(text).not.toContain('counts are not available');
    expect(d.localProgramGain).toBe(1);
    expect(d.localProgram).toEqual(
      committedLaw.localProgram
        ? { section: committedLaw.localProgram.section, quote: committedLaw.localProgram.quote }
        : null
    );
  });
  it('the shipped file: affordable room 0.8 at tier 1, text transcribed by hand', () => {
    const r = roomOf(committedLaw);
    expect(r.room.affordable).toEqual({ A: 0.8, B: 0.8, C: 0.8, D: 0.8, E: 0.8 });
    expect(r.provenance.tier).toBe(1);
    expect(r.provenance.method).toContain('page 11');
    expect(r.provenance.method).toContain('§65915');
    expect(r.provenance.method).toContain('was transcribed by hand from the rendered page');
  });
  it('the shipped file: the Local Program bars stacking at tier 1, citing 206.10(b)(5)', () => {
    expect(committedLaw.localProgram?.finding).toBe('bars');
    const s = stacksOf(committedLaw);
    expect(s).toMatchObject({ stacks: false, provenance: { tier: 1 } });
    expect(s.provenance.method).toContain('206.10(b)(5)');
    expect(s.provenance.method).toContain('does not receive any density or development bonuses');
  });
  it('the report states both near-transit rules as limits of the model, with their quotes', () => {
    const m = fitBonus(committedLawJson, liveInput, FIXTURE_CAL, [])!;
    const text = bonusReport(outWith(m)).join('\n');
    expect(UNMODELLED_TRANSIT_RULES.map((r) => r.section)).toEqual([
      'Government Code §65915(f)(3)(D)(ii)',
      'Government Code §65915(d)(2)(D)'
    ]);
    for (const rule of UNMODELLED_TRANSIT_RULES) {
      expect(text).toContain(rule.section);
      expect(text).toContain(rule.quote);
    }
    expect(text).toContain('shall not impose any maximum controls on density');
    expect(text).toContain('a height increase of up to three additional stories, or 33 feet');
    expect(bonusReport(outWith(structuredClone(m))).join('\n')).toContain('§65915(d)(2)(D)');
    expect(UNMODELLED_TRANSIT_RULES[1].why).toMatch(/only near a major transit stop/);
    expect(UNMODELLED_TRANSIT_RULES[1].why).toMatch(/story room/);
    expect(text).not.toContain('physical maximum');
  });
  it('the report lists the story room beside the room for each prototype', () => {
    const m = fitBonus(committedLawJson, liveInput, FIXTURE_CAL, [])!;
    const lines = bonusReport(outWith(m));
    expect(lines).toContain('| Prototype | Market | Affordable | Story room |');
    expect(lines).toContain('| A | 0.333333 | 0.8 | 0.4 |');
    expect(lines).toContain('| C | 0.325991 | 0.8 | 0.384615 |');
    expect(lines.join('\n')).toContain(`Story room (tier ${m.provenance.storyRoom.tier}`);
  });
  it('the report hook on a model built by hand: its figures and one line on the counts', () => {
    const m = structuredClone(fitBonus(committedLawJson, liveInput, FIXTURE_CAL, [])!);
    const lines = bonusReport(outWith(m));
    expect(bonusDiagnostics(m)).toBeUndefined();
    expect(lines.join('\n')).toContain('0.333333');
    expect(lines.filter((l) => l.includes('counts are not available'))).toHaveLength(1);
  });
  it('the report hook prints the ordinance quote when the Local Program finding was read', () => {
    const raw: unknown = JSON.parse(JSON.stringify(law({ localProgram: lp('both') })));
    const m = fitBonus(raw, liveInput, LIVE_CAL, choiceRecsWithSomeOver)!;
    const text = bonusReport(outWith(m)).join('\n');
    expect(bonusDiagnostics(m)!.localProgram).toEqual({
      section: 'SF Planning Code Sec. 206.10',
      quote: 'A quoted sentence.'
    });
    expect(text).toContain('"A quoted sentence."');
    expect(text).toContain('Sec. 206.10');
  });
  it('the report hook with no model says none was written', () => {
    expect(bonusReport(outWith(undefined)).join('\n')).toContain('No bonus model was written');
    expect(bonusReport({} as CalOutput)).toEqual(['No bonus model was written.']);
  });
  it('a live fit with records in two size bands records the same bands it writes', () => {
    const big: Option[] = [
      { type: 'V', form: 'walkup', stories: 4, homes: 30, plates: 1 },
      { type: 'V', form: 'podium', stories: 7, homes: 60, plates: 1 }
    ];
    const recs = [
      choiceRec({ stories: 7 }),
      choiceRec({ stories: 4 }),
      choiceRec({ options: big, stories: 7 }),
      choiceRec({ options: big, stories: 4 })
    ];
    const m = fitBonus(committedLawJson, liveInput, { ...LIVE_CAL, sizeMinN: 1 }, recs)!;
    expect(m.takeUp.market.upTo).toHaveLength(2);
    expect(bonusDiagnostics(m)!.bands.market.map((b) => b.upTo)).toEqual(m.takeUp.market.upTo);
    expect(bonusDiagnostics(m)!.bands.market.map((b) => b.share)).toEqual(m.takeUp.market.share);
  });
});

describe('fixture-0', () => {
  it("fixture-0's bonus has take-up 0 and parses", () => {
    const cal = parseCalibration(JSON.parse(readFileSync(FIXTURE_CALIBRATION_PATH, 'utf8')));
    expect(cal.bonus?.takeUp.market.share).toEqual([0]);
    expect(cal.bonus?.takeUp.affordable.share).toEqual([0]);
    expect(cal.bonus?.room.affordable).toEqual({ A: 0.8, B: 0.8, C: 0.8, D: 0.8, E: 0.8 });
    expect(cal.bonus?.provenance.room.tier).toBe(1);
    expect(cal.bonus?.provenance.localProgramStacks.tier).toBe(1);
  });
});
