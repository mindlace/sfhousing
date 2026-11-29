// The reward cards' data: each catalogue entry's figure and line, and the cards a win gives.
import { describe, expect, it } from 'vitest';
import { baselineFixture, FIXTURE_AS_OF } from '$lib/sim/levers/fixtures/finance';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniMarket } from '$lib/sim/world/fixtures/mini-market';
import { nextFiscal, stateYearlyFrom } from '$lib/sim-page/funding-presets';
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
  baselineFunding: baselineFixture(FIXTURE_AS_OF).baselineFunding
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
    expect(text('revolving-fund')).toBe('$100 million');
    expect(text('federal-support')).toBe('10 years');
    expect(text('no-discretionary')).toBe('0%');
    expect(text('public-bank')).toBe('$70 million');
  });

  it('state money doubled adds the state pool, yearly, rounded to two figures', () => {
    const yearly = stateYearlyFrom(cal, nextFiscal(cal.asOf))!;
    const f = figureOf(entryOf('state-double')!, cal)!;
    expect(f).toEqual({ amount: yearly, unit: 'dollars', added: true, perYear: true });
    const millions = Number(yearly.toPrecision(2)) / 1e6;
    expect(figureText(f)).toBe(`+$${millions} million a year`);
  });

  it('a missing source gives no figure', () => {
    const noState = {
      ...cal,
      baselineFunding: {
        ...cal.baselineFunding!,
        pools: cal.baselineFunding!.pools.filter((p) => p.kind !== 'state')
      }
    };
    expect(figureOf(entryOf('state-double')!, noState)).toBeNull();
  });

  it('formats amounts and counts in one formatter, singular at one', () => {
    const f: CardFigure = { amount: 7, unit: 'stories', added: false, perYear: false };
    expect(figureText(f, 1)).toBe('1 story');
    expect(figureText({ ...f, unit: 'dollars', amount: 104_400_000 })).toBe('$100 million');
    expect(figureText({ ...f, unit: 'dollars', amount: 0 })).toBe('$0 million');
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
    const state = figureText(figureOf(entryOf('state-double')!, cal)!).match(/\d+/)![0];
    expect(checked).toEqual(
      expect.arrayContaining([
        '7',
        '90',
        '20',
        '6',
        '134',
        '30',
        '5',
        '100',
        '10',
        '0',
        '70',
        state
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
