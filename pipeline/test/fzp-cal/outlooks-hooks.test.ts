import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Outlook, OutlookSet } from '../../../src/lib/sim/choice/types';
import { dayOf, isoOf } from '../../../src/lib/sim/world/dates';
import { monthFirstDay } from '../../../src/lib/sim/world/months';
import type { CalOutput } from '../../lib/fzp-cal/calibrate';
import { fitCostParts } from '../../lib/fzp-cal/cost-parts';
import { buildOutlooks, outlooksProblems, outlooksReport } from '../../lib/fzp-cal/outlooks';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const read = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../enrichment/${name}`, import.meta.url), 'utf8'));
const parts = fitCostParts(read('cost-parts.json'));
const asOf = dayOf(2026, 11, 27);

const stub = (outlooks: OutlookSet | undefined, profile: 'live' | 'fixture' = 'fixture') =>
  ({ calibration: { asOf, outlooks }, costParts: parts, profile }) as unknown as CalOutput;
const build = (raw: unknown, fixture: boolean) => buildOutlooks(raw, { asOf, parts, fixture });
const full = () => build(read('outlooks.json'), false);
const neutral = () => build(undefined, true);
const clone = (s: OutlookSet): OutlookSet => structuredClone(s);
const edited = (edit: (set: OutlookSet, o: (id: string) => Outlook) => void) => {
  const s = clone(full());
  edit(s, (id) => s.outlooks.find((o) => o.id === id)!);
  return s;
};
const live = (s: OutlookSet) => outlooksProblems(stub(s, 'live'));

describe('outlooksReport', () => {
  it('is empty on the neutral set and with no outlooks', () => {
    expect(outlooksReport(stub(neutral()))).toEqual([]);
    expect(outlooksReport(stub(undefined))).toEqual([]);
  });

  it('reports every outlook, change, source and the unsourced list on the full set', () => {
    const set = full();
    const lines = outlooksReport(stub(set, 'live'));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.some((l) => l.startsWith('#'))).toBe(false);
    for (const o of set.outlooks) {
      const head = lines.find((l) => l.startsWith(`${o.id}: ${o.label}`));
      expect(head).toBeDefined();
      expect(head!.includes('(default)')).toBe(o.id === set.default);
      for (const c of o.changes) {
        const line = lines.find(
          (l) =>
            l.includes(`${o.id}: ${c.what} from ${isoOf(c.from)} to ${c.to.toFixed(4)}`) &&
            l.includes(`${c.size.label} (tier ${c.size.tier})`) &&
            l.includes(`${c.date.label} (tier ${c.date.tier})`)
        );
        expect(line).toBeDefined();
      }
    }
    const file = read('outlooks.json');
    for (const s of Object.values(file.sources) as { label: string; url: string }[]) {
      expect(lines).toContain(`source: ${s.label}, ${s.url}`);
    }
    expect(lines.filter((l) => l.includes('labour size') && l.includes('financing'))).toHaveLength(
      1
    );
    expect(lines.some((l) => l.includes('left out'))).toBe(false);
  });

  it('says controller-high was left out when its chart shows too little growth', () => {
    const raw = read('outlooks.json');
    const high = raw.outlooks.find((o: Loose) => o.id === 'controller-high');
    for (const y of Object.keys(high.value.years)) high.value.years[y] = 100;
    const lines = outlooksReport(stub(build(raw, false), 'live'));
    expect(lines.some((l) => l.startsWith('controller-high left out') && l.includes('10%'))).toBe(
      true
    );
  });
});

describe('outlooksProblems', () => {
  it('finds none on the full set, the fixture set and the neutral fixture set', () => {
    expect(live(full())).toEqual([]);
    expect(outlooksProblems(stub(build(read('outlooks.json'), true), 'fixture'))).toEqual([]);
    expect(outlooksProblems(stub(neutral(), 'fixture'))).toEqual([]);
    expect(outlooksProblems(stub(undefined, 'fixture'))).toEqual([]);
  });

  const cases: [string, (s: OutlookSet, o: (id: string) => Outlook) => void, string][] = [
    [
      'a thirteenth distinct day',
      (s, o) => {
        const c = o('controller-low');
        for (let m = 3; m <= 14; m++)
          c.changes.push({ ...c.changes[0], from: monthFirstDay(asOf, m) });
      },
      'controller-low'
    ],
    [
      'more than 24 changes',
      (s, o) => {
        const c = o('controller-low');
        for (let i = 0; i < 25; i++) c.changes.push({ ...c.changes[0], what: 'value' });
      },
      'controller-low'
    ],
    [
      'a labour change',
      (s, o) => {
        o('tariffs-end').changes.push({ ...o('tariffs-end').changes.at(-1)!, what: 'labour' });
      },
      'tariffs-end'
    ],
    [
      'a size of tier 4',
      (s, o) => {
        o('controller-low').changes[0].size.tier = 4;
      },
      'controller-low'
    ],
    [
      'a day that is not a month first day',
      (s, o) => {
        o('controller-low').changes[0].from += 3;
      },
      'controller-low'
    ],
    [
      'a day not after the dataset date',
      (s, o) => {
        o('controller-low').changes[0].from = asOf - 40;
      },
      'controller-low'
    ],
    [
      'changes out of order',
      (s, o) => {
        o('controller-low').changes.reverse();
      },
      'controller-low'
    ],
    [
      'two changes of one what on one day',
      (s, o) => {
        const c = o('controller-low').changes;
        c.push({ ...c[0] });
      },
      'controller-low'
    ],
    [
      'a multiple outside its bounds',
      (s, o) => {
        o('controller-low').changes[0].to = 5;
      },
      'controller-low'
    ],
    [
      'an unknown what',
      (s, o) => {
        o('controller-low').changes[0].what = 'bogus';
      },
      'controller-low'
    ],
    [
      'a residual change outside today-holds',
      (s, o) => {
        o('controller-low').changes.unshift({ ...o('today-holds').changes[0] });
      },
      'controller-low'
    ],
    [
      'the id custom',
      (s, o) => {
        o('tariffs-end').id = 'custom';
      },
      'custom'
    ],
    [
      'a line over 120 characters',
      (s, o) => {
        o('controller-low').line = 'x'.repeat(121);
      },
      'controller-low'
    ],
    [
      'today-holds without its residual change',
      (s, o) => {
        o('today-holds').changes[0].to = 0.9;
      },
      'today-holds'
    ],
    [
      'today-holds absent',
      (s) => {
        s.outlooks = s.outlooks.filter((o) => o.id !== 'today-holds');
      },
      'today-holds'
    ],
    [
      'a default the set lacks',
      (s) => {
        s.default = 'nowhere';
      },
      'nowhere'
    ]
  ];
  for (const [name, edit, id] of cases) {
    it(`names the outlook for ${name}`, () => {
      const out = outlooksProblems(stub(edited(edit), 'fixture'));
      expect(out.some((p) => p.startsWith(`outlooks: ${id}: `))).toBe(true);
    });
  }

  it('wants controller-low as the live default, and controller-low and tariffs-end present', () => {
    expect(live(edited((s) => (s.default = 'today-holds'))).length).toBeGreaterThan(0);
    expect(
      live(edited((s) => (s.outlooks = s.outlooks.filter((o) => o.id !== 'controller-low')))).length
    ).toBeGreaterThan(0);
    expect(
      live(edited((s) => (s.outlooks = s.outlooks.filter((o) => o.id !== 'tariffs-end')))).length
    ).toBeGreaterThan(0);
    expect(live(neutral()).length).toBeGreaterThan(0);
    expect(outlooksProblems(stub(undefined, 'live')).length).toBeGreaterThan(0);
  });
});
