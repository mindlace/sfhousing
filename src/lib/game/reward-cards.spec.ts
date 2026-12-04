// The reward cards' data: each catalogue entry's figure and line, and the cards a win gives.
import { describe, expect, it } from 'vitest';
import { baselineFixture, FIXTURE_AS_OF, withStateBond } from '$lib/sim/levers/fixtures/finance';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniMarket } from '$lib/sim/world/fixtures/mini-market';
import { parseCalibration } from '$lib/timelapse/model';
import type { Calibration } from '$lib/timelapse/types';
import { CATALOGUE, entryOf, type PolicyKey } from './catalogue/rounds';
import { figureOf, figureText, rewardCards, type CardFigure } from './reward-cards';
import { NEW_GAME, type GameState } from './state';

const miniCal = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const cal: Calibration = {
  ...miniCal,
  asOf: FIXTURE_AS_OF,
  market: miniMarket(),
  baselineFunding: withStateBond(baselineFixture(FIXTURE_AS_OF).baselineFunding)
};
const at = (round: number, finished = false): GameState => ({
  ...NEW_GAME,
  phase: 'runs',
  round,
  finished
});
const round0 = at(0);
const round1 = at(1);
const round4 = at(4);
const finished = at(4, true);

describe('the card figures', () => {
  it('gives each entry the spec table figure', () => {
    const text = (k: PolicyKey) => figureText(figureOf(entryOf(k)!, cal)!);
    expect(text('transit-rail')).toBe('7 stories');
    expect(text('sb423-clock')).toBe('90 days');
    expect(text('housing-bond')).toBe('20 years');
    expect(text('transit-metro')).toBe('6 stories');
    expect(text('benchmark-permits')).toBe('134 days');
    expect(text('general-revenue')).toBe('30 years');
    expect(text('transit-bus')).toBe('5 stories');
    expect(text('regional-bond')).toBe('$1.2 billion');
    expect(text('federal-support')).toBe('10 years');
    expect(text('no-discretionary')).toBe('0%');
    expect(text('public-bank')).toBe('$70 million');
  });

  it("the second state bond is the dataset stream's runs, summed, rounded to two figures", () => {
    // withStateBond: five paying runs of 80,773,858, then a closing run of 0.
    const f = figureOf(entryOf('state-bond-next')!, cal)!;
    expect(f).toEqual({ amount: 5 * 80_773_858, unit: 'dollars', added: false, perYear: false });
    expect(figureText(f)).toBe('$400 million');
  });

  it('a missing source gives no figure; the retired entry has none', () => {
    const noBond = { ...cal, baselineFunding: baselineFixture(FIXTURE_AS_OF).baselineFunding };
    expect(figureOf(entryOf('state-bond-next')!, noBond)).toBeNull();
    expect(figureOf(entryOf('state-double')!, cal)).toBeNull();
  });

  it('formats amounts and counts in one formatter, singular at one', () => {
    const f: CardFigure = { amount: 7, unit: 'stories', added: false, perYear: false };
    expect(figureText(f, 1)).toBe('1 story');
    expect(figureText({ ...f, unit: 'dollars', amount: 104_400_000 })).toBe('$100 million');
    expect(figureText({ ...f, unit: 'dollars', amount: 0 })).toBe('$0 million');
  });

  it('billion-scale dollars read in billions at one decimal, no trailing .0', () => {
    const d: CardFigure = { amount: 0, unit: 'dollars', added: false, perYear: false };
    expect(figureText({ ...d, amount: 1_222_624_000 })).toBe('$1.2 billion');
    expect(figureText({ ...d, amount: 1_000_000_000 })).toBe('$1 billion');
    expect(figureText({ ...d, amount: 12_400_000_000, perYear: true })).toBe(
      '$12.4 billion a year'
    );
    expect(figureText({ ...d, amount: 990_000_000 })).toBe('$990 million');
    expect(figureText({ ...d, amount: 999_400_000 })).toBe('$1 billion');
  });

  it('no card line repeats its figure', () => {
    const checked: string[] = [];
    for (const e of CATALOGUE) {
      const f = figureOf(e, cal);
      if (f === null) continue;
      for (const numeral of figureText(f).match(/\d+/g) ?? []) {
        checked.push(numeral);
        expect(e.cardLine).not.toContain(numeral);
      }
    }
    expect(checked).toEqual(
      expect.arrayContaining([
        '7',
        '90',
        '20',
        '6',
        '134',
        '30',
        '5',
        '1',
        '2',
        '10',
        '0',
        '70',
        '400'
      ])
    );
  });
});

describe('rewardCards', () => {
  it('round 1 gives three cards in catalogue order; a finishing win one; finished before none', () => {
    const cards = rewardCards(round0, round1, cal);
    expect(cards.map((c) => [c.title, c.kindName, c.line])).toEqual([
      ['Taller near BART and Caltrain', 'Zoning', 'Walking distance to a station.'],
      ['SB 423 clock', 'Permitting', "The state's deadline. 180 for the biggest."],
      ['Housing bond', 'Public money', 'Borrow now, build affordable homes.']
    ]);
    expect(rewardCards(round4, finished, cal)).toEqual([
      {
        key: 'every-policy',
        kind: null,
        kindName: null,
        title: 'Every policy',
        icon: 'every-policy',
        figure: null,
        line: 'Every lever is yours to add and edit.'
      }
    ]);
    expect(rewardCards(finished, finished, cal)).toEqual([]);
  });
});
