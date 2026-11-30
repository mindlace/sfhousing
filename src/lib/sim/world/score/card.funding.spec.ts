// `cardAt` on the mini money world (S1): every affordable row's card carries `funding`, a market
// row's does not. Test values only (tier 4).
import { describe, expect, it } from 'vitest';
import type { Massing } from '$lib/sim/world/input/types';
import type { Day } from '$lib/timelapse/time';
import { MINI_PROJECTS } from '../fixtures/mini-projects';
import { miniAffordable } from '../fixtures/money-mini';
import { moneyCtx, moneyRun, moneyTimeline } from '../money/test/system';
import { miniDoc } from '../policy/test/fixtures';
import { firstDay, scheduleAt } from '../read';
import { staticsOf } from '../statics';
import { BACKING_CITY, FIN_NONE, NO_DAY, ORIGIN_MASTER, ORIGIN_PIPELINE } from '../types';
import { cardAt } from './card';
import { isVisible } from './project-card';
import type { CardDeps } from './types';

const NOT_DRAWN: Massing = { footprint: [] };
const DEPS: CardDeps = {
  qualityRules: new Map(),
  building: () => NOT_DRAWN,
  logOnce() {},
  record: () => ({ neighborhood: 'Hood', landUse: 'Use', eligible: false, existingUnits: 0 }),
  buildable: () => 3
};

describe('cardAt: funding on the mini money world', () => {
  const ctx = moneyCtx({
    projects: { [MINI_PROJECTS.permitFiled]: { affordable: { ...miniAffordable()[0] } } }
  });
  const statics = staticsOf(ctx.input);
  const timeline = moneyTimeline(miniDoc(), ctx);
  const frame = timeline.frameAt(1);
  const { world } = moneyRun(ctx, timeline, 1, ctx.windowMonths);
  const p = world.projects;

  /** The card of `row` on `day`, which must be the project the card shows. */
  function cardOf(row: number, day: Day) {
    const s = scheduleAt(world, statics, row, day)!;
    expect(s).not.toBeNull();
    const card = cardAt(world, statics, frame, DEPS, s.parcelIds[0], day, s.projectId).summary
      .project!;
    expect(card.projectId).toBe(s.projectId);
    return card;
  }

  const rows = Array.from({ length: p.n }, (_, r) => r).filter(
    (r) => p.origin[r] !== ORIGIN_MASTER
  );
  const affordable = rows.filter((r) => p.fin[r] !== FIN_NONE);

  it('every affordable row has funding on its first day', () => {
    expect(affordable.length).toBeGreaterThan(0);
    for (const r of affordable) {
      const day = Math.max(firstDay(world, r), statics.asOf);
      expect(cardOf(r, day).funding, `row ${r}`).not.toBeNull();
    }
  });

  it('a recorded City-backed pipeline row has funding', () => {
    const recorded = affordable.filter(
      (r) =>
        p.origin[r] === ORIGIN_PIPELINE &&
        p.backing[r] === BACKING_CITY &&
        statics.projects[p.src[r]].id === MINI_PROJECTS.permitFiled
    );
    expect(recorded).toHaveLength(1);
    expect(cardOf(recorded[0], statics.asOf).funding).not.toBeNull();
  });

  it('an affordable row waiting for its award has funding', () => {
    // Ready and not yet awarded on its ready day.
    const waiting = affordable.filter(
      (r) => p.ready[r] !== NO_DAY && (p.awarded[r] === NO_DAY || p.awarded[r] > p.ready[r])
    );
    expect(waiting.length).toBeGreaterThan(0);
    for (const r of waiting) {
      const day = Math.max(p.ready[r], statics.asOf);
      expect(cardOf(r, day).funding, `row ${r}`).not.toBeNull();
    }
  });

  it('a market row has none', () => {
    // The market rows a card shows on that day: on a lot, and not long ended.
    const dayOf = (r: number) => Math.max(firstDay(world, r), statics.asOf);
    const market = rows.filter((r) => {
      if (p.fin[r] !== FIN_NONE) return false;
      const s = scheduleAt(world, statics, r, dayOf(r));
      return s !== null && s.parcelIds.length > 0 && isVisible(s, dayOf(r));
    });
    expect(market.length).toBeGreaterThan(0);
    for (const r of market) expect(cardOf(r, dayOf(r)).funding, `row ${r}`).toBeNull();
  });
});
