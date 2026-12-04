import { describe, expect, it } from 'vitest';
import { cityOf, owedAt, perFundedHome, type Money } from '$lib/sim/world/score/finance';
import { formatCount, formatPercent } from '$lib/scoreboard/format';
import { INCOME_TIERS } from '$lib/timelapse/types';
import { MARKET_FUNDING_SENTENCE } from '$lib/sim-page/funding-copy';
import { fixtureCalibration } from './fixtures/calibration';
import { MONEY_LAST, MONEY_SCORE } from './fixtures/money';
import { plainSources } from './money-view';
import { TIER_SOURCES as TIERS } from '$lib/sim/world/score/finance';
import { formatDollars, formatDollarsExact } from './format';
import { marketSentence } from './market-view';
import {
  affordableLine,
  allLine,
  bySourceColumns,
  cityLine,
  fundedLine,
  limitLines,
  lostGrantsLine,
  marketText,
  moneyAt,
  owedLines,
  receivedCell,
  tiersAt,
  TIERS_FUNDED_SENTENCE,
  TIERS_UNRECORDED_SENTENCE,
  moneyFigureAt,
  PER_FUNDED_HOME_NOTE,
  pipelineLine,
  roundLines,
  waitingLine
} from './money-view';
import type { RoundsModel } from '$lib/timelapse/types';
import { LEGACY_UNCAPPED_DOLLARS } from '$lib/timelapse/model';

const money = MONEY_SCORE.money as Money;
const tiers = MONEY_SCORE.tiers!;
const L = MONEY_LAST;

describe('moneyAt and tiersAt', () => {
  it('moneyAt and tiersAt at month 0 and the last month', () => {
    for (const i of [0, L]) {
      const m = moneyAt(money, i);
      expect(m.spent).toBe(money.publicSpent[i]);
      expect(m.citySpent).toBe(cityOf(money, i));
      expect(m.perFundedHome).toBe(perFundedHome(money, i, 'all'));
      expect(m.cityPerFundedHome).toBe(perFundedHome(money, i, 'city'));
      expect(m.fundedHomes).toBe(money.fundedHomes[i]);
      expect(m.pools.map((p) => p.id)).toEqual(money.pools.map((p) => p.id));
      m.pools.forEach((p, k) => {
        const s = money.pools[k];
        expect(p).toEqual({
          id: s.id,
          label: s.label,
          kind: s.kind,
          received: s.received[i],
          spent: s.spent[i],
          out: s.out[i],
          repaid: s.repaid[i],
          lost: s.lost[i],
          lostCredit: s.lostCredit[i]
        });
      });

      const t = tiersAt(tiers, i);
      expect(t.rows.map((r) => r.tier)).toEqual([...INCOME_TIERS]);
      t.rows.forEach((r, k) => {
        const target = tiers.targets.find((x) => x.target.tier === r.tier)!;
        expect(r.homes).toBe(tiers.baseline[r.tier] + tiers.completed[i][r.tier]);
        expect(r.target).toBe(target.target.units);
        expect(r.fraction).toBe(target.fraction[i]);
        expect(k).toBe(INCOME_TIERS.indexOf(r.tier));
      });
      expect(t.unrecorded).toBe(tiers.baseline.unrecorded + tiers.completed[i].unrecorded);
      const c = tiers.completed[i];
      const b = tiers.baseline;
      expect(t.affordable).toBe(
        b.veryLow +
          b.low +
          b.moderate +
          b.unrecorded +
          c.veryLow +
          c.low +
          c.moderate +
          c.unrecorded
      );
    }
    // The fixture changes at the last month, so the two reads differ.
    expect(moneyAt(money, L).fundedHomes).not.toBe(moneyAt(money, L - 1).fundedHomes);
  });

  it('month 0 has no NaN', () => {
    const m = moneyAt(money, 0);
    const t = tiersAt(tiers, 0);
    const texts = [
      cityLine(m),
      allLine(m, money.publicSpent[0]),
      lostGrantsLine(m, 1),
      fundedLine(m),
      ...owedLines(money, 0),
      ...limitLines(money.limits).map((l) => `${l.word} ${l.text}`),
      affordableLine(t)
    ].filter((s): s is string => s !== null);
    for (const s of texts) expect(s).not.toMatch(/NaN|Infinity/);
    expect(cityLine(m)).toBe('City money: no homes funded yet · $0 spent so far');
    expect(allLine(m, money.publicSpent[0])).toBe(
      'All public money: no homes funded yet · $0 spent so far'
    );
  });
});

describe('row texts', () => {
  it('lost-grants line: everything at 1, 50% at 0.5, absent at 0', () => {
    const m = moneyAt(money, L);
    const sum = m.pools.reduce((s, p) => s + p.lost - p.lostCredit, 0);
    expect(sum).toBe(500_000);
    expect(lostGrantsLine(m, 1)).toBe(
      `Grants paid to projects that stopped after construction began, counted as lost (assumption): ${formatDollars(sum)}. They are in Spent.`
    );
    expect(lostGrantsLine(m, 0.5)).toBe(
      `Grants paid to projects that stopped after construction began, ${formatPercent(0.5)} counted as lost (assumption): ${formatDollars(sum)}. They are in Spent.`
    );
    expect(lostGrantsLine(m, 0.5)).toContain('50% counted as lost');
    expect(lostGrantsLine(m, 0)).toBeNull();
    // No lost grants before the last month: no line.
    expect(lostGrantsLine(moneyAt(money, L - 1), 1)).toBeNull();
  });

  it('repayment line from owedAt(entry, received[i])', () => {
    expect(owedLines(money, 0)).toEqual([]);
    for (const i of [12, L]) {
      const entry = money.owed[0];
      const pool = money.pools.find((p) => p.id === entry.pool)!;
      const received = pool.received[i];
      expect(owedLines(money, i)).toEqual([
        `${pool.label}: ${formatDollars(received)} borrowed, ${formatDollars(owedAt(entry, received))} to repay over the years it is paid (not adjusted for inflation).`
      ]);
    }
  });

  it('City line first and its figure is perFundedHome(money, i, "city")', () => {
    const m = moneyAt(money, L);
    const city = perFundedHome(money, L, 'city')!;
    expect(city).not.toBeNull();
    expect(cityLine(m)).toBe(
      `City money: ${formatDollarsExact(city)} per funded home · ${formatDollars(cityOf(money, L))} spent so far`
    );
    const noCity: Money = {
      ...money,
      pools: money.pools.filter((p) => p.kind === 'state' || p.kind === 'federal')
    };
    expect(cityLine(moneyAt(noCity, L))).toBeNull();
  });

  it('all line uses perFundedHome(money, i, "all")', () => {
    const m = moneyAt(money, L);
    const all = perFundedHome(money, L, 'all')!;
    expect(all).not.toBeNull();
    expect(allLine(m, money.publicSpent[L])).toBe(
      `All public money: ${formatDollarsExact(all)} per funded home · ${formatDollars(money.publicSpent[L])} spent so far`
    );
  });

  it('funded line', () => {
    expect(fundedLine(moneyAt(money, L))).toBe('Funded homes finished: 3.');
  });

  it('limits ordered exceeded first', () => {
    expect(money.limits.map((l) => l.exceeded)).toEqual([false, true]);
    const lines = limitLines(money.limits);
    expect(lines.map((l) => l.word)).toEqual(['Over:', 'Within:']);
    expect(lines[0].text).toBe(money.limits[1].text);
    expect(lines[0].provenance).toBe(money.limits[1].provenance);
    expect(lines[1].text).toBe(money.limits[0].text);
    expect(limitLines([])).toEqual([]);
  });

  it('by-source columns drop the zero ones', () => {
    expect(bySourceColumns(moneyAt(money, 0))).toEqual(['received']);
    expect(bySourceColumns(moneyAt(money, L - 1))).toEqual(['received', 'spent', 'out']);
    expect(bySourceColumns(moneyAt(money, L))).toEqual([
      'received',
      'spent',
      'out',
      'repaid',
      'lostCredit'
    ]);
  });

  it('drops an all-zero Received column', () => {
    const m = moneyAt(money, 0);
    const none = { ...m, pools: m.pools.map((p) => ({ ...p, received: 0 })) };
    expect(bySourceColumns(none)).not.toContain('received');
    expect(bySourceColumns(m)).toContain('received');
  });

  it('a Received cell reads No ceiling at LEGACY_UNCAPPED_DOLLARS, dollars otherwise', () => {
    expect(receivedCell(LEGACY_UNCAPPED_DOLLARS)).toBe('No ceiling');
    expect(receivedCell(LEGACY_UNCAPPED_DOLLARS * 3)).toBe('No ceiling');
    expect(receivedCell(20_000_000)).toBe(formatDollars(20_000_000));
    expect(receivedCell(0)).toBe(formatDollars(0));
  });

  it('the two F13 tier sentences', () => {
    expect(TIERS_FUNDED_SENTENCE).toBe(
      "An affordable project's homes are counted in the income levels of the programmes that pay it, in proportion to what each pays."
    );
    expect(TIERS_UNRECORDED_SENTENCE).toBe(
      'Homes in real private projects whose records give no income level are counted here and never guessed into a level. Private projects of 10 homes or more count their on-site affordable homes at the legal rate, assuming they build them on site (tier 2).'
    );
  });

  it('affordable line', () => {
    const t = tiersAt(tiers, L);
    expect(affordableLine(t)).toBe(`Affordable homes so far: ${formatCount(t.affordable)}`);
  });
});

describe('marketText', () => {
  it('ends with MARKET_FUNDING_SENTENCE under private, the Release 1 text under all', () => {
    const cal = fixtureCalibration();
    expect(cal.market && cal.baselineFunding).toBeTruthy();
    expect(marketText(cal)).toBe(`${marketSentence(cal, 'private')} ${MARKET_FUNDING_SENTENCE}`);
    const all = structuredClone(cal);
    delete all.baselineFunding;
    expect(marketText(all)).toBe(marketSentence(all, 'all'));
    expect(marketText(all)).not.toContain(MARKET_FUNDING_SENTENCE);
    const none = structuredClone(cal);
    delete none.market;
    expect(marketText(none)).toBeNull();
  });
});

describe('moneyFigureAt', () => {
  it('a view money gives the by-month figure at i, a scored one its own month', () => {
    const base = money;
    const n = base.fundedHomes.length;
    const view = {
      ...base,
      perFundedHome: { all: 7, city: 8 },
      perFundedHomeByMonth: {
        all: Array.from({ length: n }, (_, k) => (k === 2 ? null : 100 + k)),
        city: Array.from({ length: n }, (_, k) => 200 + k)
      }
    };
    expect(moneyFigureAt(view, 3)).toEqual({ perFundedHome: { all: 103, city: 203 } });
    expect(moneyFigureAt(view, 2).perFundedHome.all).toBeNull();
    expect(moneyFigureAt(base, L).perFundedHome).toEqual({
      all: perFundedHome(base, L, 'all'),
      city: perFundedHome(base, L, 'city')
    });
    expect(moneyFigureAt(base, 1).perFundedHome.all).toBe(moneyAt(base, 1).perFundedHome);
  });
});

describe('plainSources', () => {
  it('no plain label says RHNA; the citations (links) keep their document names', () => {
    expect(TIERS.some((p) => /RHNA/.test(p.label))).toBe(true);
    const plain = plainSources(TIERS);
    for (const p of plain) expect(p.label).not.toMatch(/RHNA/);
    expect(plain.map((p) => p.label)).toContain(
      'Homes completed since the start of the goal period, by income tier (net)'
    );
    expect(plain.map((p) => p.label)).toContain('State 2023-2031 targets by income tier');
    // Everything else is the hashed entry as it is.
    plain.forEach((p, k) => {
      expect(p.sources).toEqual(TIERS[k].sources);
      expect(p.tier).toBe(TIERS[k].tier);
    });
    expect(plainSources([{ tier: 0, label: 'Other', sources: [], method: 'm' }])[0].label).toBe(
      'Other'
    );
  });
});

describe('round rows, waiting and pipeline lines', () => {
  const N = 12;
  const series = (f: (k: number) => number) => Array.from({ length: N }, (_, k) => f(k));
  const base = money.pools[0];
  const pool = (id: string, label: string, round: boolean, apps: number[], awards: number[]) => ({
    ...base,
    id,
    label,
    round,
    applications: apps,
    awards,
    received: series(() => 0),
    committed: series(() => 0),
    out: series(() => 0),
    spent: series(() => 0),
    repaid: series(() => 0),
    lost: series(() => 0),
    lostCredit: series(() => 0)
  });
  const rm = {
    ...money,
    pools: [
      pool(
        'federal',
        'Federal pool',
        true,
        series((k) => ({ 2: 1, 4: 2, 7: 2 })[k] ?? 0),
        series((k) => ({ 3: 2, 6: 1 })[k] ?? 0)
      ),
      pool(
        'state',
        'State pool',
        true,
        series(() => 0),
        series(() => 0)
      ),
      pool(
        'go',
        'City bonds',
        false,
        series(() => 0),
        series(() => 0)
      )
    ],
    waiting: series(() => 1240),
    pipeline: series(() => 5310)
  } as unknown as Money;
  const rounds = {
    programmes: [
      { pool: 'federal', label: 'Federal tax credits' },
      { pool: 'state', label: 'State programmes' }
    ]
  } as unknown as RoundsModel;

  it('roundLines: counts summed through the month; at month 4 "3 applied · 2 awarded", at 8 "5 applied · 3 awarded"', () => {
    expect(roundLines(rm, 4, rounds)[0].counts).toBe('3 applied · 2 awarded');
    expect(roundLines(rm, 8, rounds)[0].counts).toBe('5 applied · 3 awarded');
  });

  it("roundLines: labelled with the C2 programme's label, not the pool's", () => {
    expect(roundLines(rm, 4, rounds)).toEqual([
      { pool: 'federal', label: 'Federal tax credits', counts: '3 applied · 2 awarded' }
    ]);
  });

  it('roundLines: a round programme with no application so far has no row; a balance pool never', () => {
    expect(roundLines(rm, 1, rounds)).toEqual([]);
    expect(roundLines(rm, 11, rounds).map((r) => r.pool)).toEqual(['federal']);
  });

  it('waitingLine and pipelineLine read "Waiting for an award: 1,240 homes" and "City pipeline: 5,310 homes"', () => {
    expect(waitingLine(rm, 3)).toBe('Waiting for an award: 1,240 homes');
    expect(pipelineLine(rm, 3)).toBe('City pipeline: 5,310 homes');
  });

  it('the note reads as the spec words it', () => {
    expect(PER_FUNDED_HOME_NOTE).toBe('High early in the forecast; falls as projects finish.');
  });

  it('regression check: per-home rows at a value read "City money: $412,000 per funded home · $1.2 billion spent so far"', () => {
    const m = moneyAt(money, L);
    expect(cityLine({ ...m, cityPerFundedHome: 412_000, citySpent: 1.2e9 })).toBe(
      'City money: $412,000 per funded home · $1.2 billion spent so far'
    );
  });

  it('regression check: fundedLine reads "Funded homes finished: 3,420."', () => {
    expect(fundedLine({ ...moneyAt(money, L), fundedHomes: 3420 })).toBe(
      'Funded homes finished: 3,420.'
    );
  });
});
