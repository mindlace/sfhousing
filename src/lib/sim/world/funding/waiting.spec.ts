// Waiting (money-limited spec, sec-design-p4, sec-tests "Waiting"): an application waits with no
// expiry and keeps its place, by the month and day it applied. Its clock is never reset, a re-make
// keeps it, and with federal credits withdrawn the line holds at most one row a lot and kind.
import { describe, expect, it } from 'vitest';
import { miniFinance } from '$lib/sim/world/fixtures/mini-finance';
import type { SimInput } from '$lib/sim/world/input/types';
import type { Pool, Programme } from '$lib/timelapse/types';
import { DEFAULT_POLICY4 } from '$lib/timeline/policy4';
import { fundPolicy, miniDoc, span, termsPolicy } from '../policy/test/fixtures';
import { staticsOf } from '../statics';
import type { World } from '../types';
import { KIND_AFFORDABLE, fundOf } from './columns';
import { fundedMini, moneyTimeline, runFunded } from './test/fixtures';

type Finance = NonNullable<SimInput['finance']>;

const { asOf } = fundedMini();
const ADDED = 'u-added';
const TERMS = termsPolicy('terms', { guaranteeRateCut: 0.01 });

/** `miniFinance(asOf)` with the federal pool off for good: every affordable application waits. */
function creditsOffFinance(): Finance {
  const fin = miniFinance(asOf);
  return { ...fin, off: [...fin.off, { pool: 'federal', from: asOf, to: null }] };
}

const creditsOff = fundedMini(creditsOffFinance());
const statics = staticsOf(creditsOff);
const timeline = moneyTimeline(creditsOff, DEFAULT_POLICY4);

interface Seen {
  lot: number;
  kind: number;
  month: number;
  applied: number;
}

/** The waiting rows of `world` now, by seq. */
function waitingRows(world: World): Map<number, Seen> {
  const { line } = fundOf(world);
  const rows = new Map<number, Seen>();
  for (let i = 0; i < line.n; i++) {
    if (line.gone[i] === 1) continue;
    rows.set(line.seq[i], {
      lot: line.lot[i],
      kind: line.kind[i],
      month: line.month[i],
      applied: line.applied[i]
    });
  }
  return rows;
}

describe('waiting with no expiry', () => {
  it('a row waits past 24 months with its month and day unchanged, and the line stays one row a lot and kind', () => {
    const first = new Map<number, Seen>();
    let oldest = 0;
    runFunded(statics, timeline, 1, 120, {
      afterStep(w) {
        const seen = new Set<string>();
        for (const [seq, r] of waitingRows(w)) {
          const was = first.get(seq);
          if (was) expect(r).toEqual(was);
          else first.set(seq, r);
          if (r.kind === KIND_AFFORDABLE) oldest = Math.max(oldest, w.month - r.month);
          expect(seen.has(`${r.lot}:${r.kind}`)).toBe(false);
          seen.add(`${r.lot}:${r.kind}`);
        }
      }
    });
    // With credits withdrawn no affordable row is awarded: one waits past the old 24 months.
    expect(oldest).toBeGreaterThan(24);
  });

  it('a re-make keeps the place: month and day applied are unchanged', () => {
    const pool: Pool = {
      id: ADDED,
      kind: 'generalRevenue',
      label: ADDED,
      inflows: [{ kind: 'yearly', from: asOf, to: null, dollarsPerYear: 1_000_000 }],
      debt: null,
      leverage: 1
    };
    const grant: Programme = {
      id: `${ADDED}-grant`,
      label: ADDED,
      pool: ADDED,
      reach: 'affordable',
      instrument: { kind: 'grant', share: 0.2 },
      from: asOf,
      to: null,
      minHomes: 2,
      tiers: { veryLow: 0.4, low: 0.4, moderate: 0.2, aboveModerate: 0 }
    };
    const added = fundPolicy('added', ADDED, pool, [grant]);
    added.spans = [span(asOf, 10, null, added.spans[0].what)];
    const t = moneyTimeline(creditsOff, miniDoc(TERMS, added));
    expect(t.changes()).toContain(10);
    let remade = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const before = new Map<number, Seen>();
      runFunded(statics, t, seed, 40, {
        afterStep(w, m) {
          const rows = waitingRows(w);
          if (m === 9) for (const [s, r] of rows) before.set(s, r);
          if (m === 10)
            for (const [s, r] of rows) {
              const b = before.get(s);
              if (!b) continue;
              expect(r).toEqual(b);
              remade++;
            }
        }
      });
    }
    expect(remade).toBeGreaterThan(0);
  });
});
