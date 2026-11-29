// The calibration step wired once (contracts spec, "The calibration step, wired once" and "Hooks
// this unit adds beside the rows"): the enrichment reads, the new fits' calls and results, the
// report hooks' lines and the problems hooks' build gate (V42).
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BonusModel } from '../../../src/lib/sim/choice/types';
import { NEUTRAL_COST_PARTS } from '../../../src/lib/sim/choice/types';
import { FIXTURE_PROFILE } from '../../config';
import type { OverLimitTarget } from '../../lib/building-records';
import { calibrate } from '../../lib/fzp-cal/calibrate';
import type { ChoiceRecord } from '../../lib/fzp-cal/choice-fit';
import { FIXTURE_CAL } from '../../lib/fzp-cal/config';
import { fundingBoundsOf } from '../../lib/fzp-cal/funding';
import { calibrationHookProblems } from '../../lib/fzp-cal/invariants';
import { readLock } from '../../lib/lock';
import { build } from '../../steps/build';
import { readEnrichment } from '../../steps/calibration';
import { miniCalInput } from './mini-cal-input';

/** What the mocks return and what they saw; every mock runs the real stub unless set. */
const h = vi.hoisted(() => ({
  initLines: [] as string[],
  outlookLines: [] as string[],
  costPartsLines: [] as string[],
  bonusLines: [] as string[],
  fundingDatesLines: [] as string[],
  bonusProblems: [] as string[],
  bonus: undefined as unknown,
  overLimit: undefined as unknown,
  seen: { bonus: undefined as unknown, overLimit: undefined as unknown }
}));

vi.mock('../../lib/fzp-cal/outlooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/fzp-cal/outlooks')>()),
  outlooksReport: () => h.outlookLines
}));
vi.mock('../../lib/fzp-cal/cost-parts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/fzp-cal/cost-parts')>()),
  costPartsReport: () => h.costPartsLines
}));
vi.mock('../../lib/fzp-cal/funding-dates', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/fzp-cal/funding-dates')>()),
  fundingDatesReport: () => h.fundingDatesLines
}));
vi.mock('../../lib/fzp-cal/initiation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/fzp-cal/initiation')>()),
  initiationReportExtra: () => h.initLines
}));
vi.mock('../../lib/fzp-cal/bonus', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/fzp-cal/bonus')>();
  return {
    ...real,
    fitBonus: (...a: Parameters<typeof real.fitBonus>) => {
      h.seen.bonus = a[3];
      return h.bonus === undefined ? real.fitBonus(...a) : h.bonus;
    },
    bonusProblems: () => h.bonusProblems,
    bonusReport: () => h.bonusLines
  };
});
vi.mock('../../lib/building-records', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/building-records')>();
  return {
    ...real,
    overLimitTargets: (...a: Parameters<typeof real.overLimitTargets>) => {
      h.seen.overLimit = a[0];
      return h.overLimit === undefined ? real.overLimitTargets(...a) : h.overLimit;
    }
  };
});

afterEach(() => {
  h.initLines = [];
  h.outlookLines = [];
  h.costPartsLines = [];
  h.bonusLines = [];
  h.fundingDatesLines = [];
  h.bonusProblems = [];
  h.bonus = undefined;
  h.overLimit = undefined;
  h.seen = { bonus: undefined, overLimit: undefined };
});

const tmp = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

function dirWith(files: Record<string, string>): string {
  const dir = tmp('sfh-enrichment-');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

/** The lines of the section headed `heading`, up to the next `## ` heading. */
function sectionOf(md: string, heading: string): string {
  const at = md.indexOf(`${heading}\n`);
  expect(at).toBeGreaterThanOrEqual(0);
  const next = md.indexOf('\n## ', at + heading.length);
  return md.slice(at, next < 0 ? undefined : next);
}

const PROTOTYPES = ['A', 'B', 'C', 'D', 'E'] as const;
const zeroRoom = Object.fromEntries(
  PROTOTYPES.map((id) => [id, 0])
) as BonusModel['room']['market'];
const testProvenance = {
  tier: 4 as const,
  label: 'test bonus (invented)',
  sources: [],
  method: 'm'
};
/** A bonus that parses: no room, no take-up. */
const M: BonusModel = {
  room: { market: zeroRoom, affordable: zeroRoom },
  storyRoom: { A: 0.4, B: 0.375, C: 0.384615, D: 0.333333, E: 0.5 },
  takeUp: { market: { upTo: [999999], share: [0] }, affordable: { upTo: [999999], share: [0] } },
  localProgramStacks: false,
  nearTransit: null,
  provenance: {
    room: testProvenance,
    storyRoom: testProvenance,
    takeUp: testProvenance,
    localProgramStacks: testProvenance,
    nearTransit: testProvenance
  }
};
const OL: OverLimitTarget[] = [];

describe('readEnrichment', () => {
  it('reads each file when present and gives undefined when absent', () => {
    expect(readEnrichment(tmp('sfh-enrichment-empty-'))).toEqual({
      costParts: undefined,
      outlooks: undefined,
      bonusLaw: undefined,
      fundingDates: undefined,
      ctcacAwards: undefined
    });
    expect(
      readEnrichment(dirWith({ 'outlooks.json': '{"a":1}', 'ctcac-sf-awards.csv': 'x,y\n' }))
    ).toMatchObject({ outlooks: { a: 1 }, ctcacAwards: 'x,y\n' });
    expect(() => readEnrichment(dirWith({ 'bonus-law.json': '{' }))).toThrow(/bonus-law\.json/);
  });
});

describe('calibrate with the hooks', () => {
  it("a report hook's lines appear in the report", async () => {
    h.outlookLines = ['outlook line'];
    h.initLines = ['init line'];
    const out = await calibrate(miniCalInput(), FIXTURE_CAL);
    expect(out.reportMd).toContain('## 18. Outlooks\n\noutlook line');
    expect(sectionOf(out.reportMd, '## 5. Initiation')).toContain('init line');
    expect(out.reportMd).not.toContain('## 17. Cost parts');
  });

  it("writes each new fit's heading over its hook's lines, after section 16", async () => {
    h.costPartsLines = ['parts line'];
    h.outlookLines = ['outlook line'];
    h.bonusLines = ['bonus line'];
    h.fundingDatesLines = ['dates line'];
    const md = (await calibrate(miniCalInput(), FIXTURE_CAL)).reportMd;
    expect(
      md.endsWith(
        '## 17. Cost parts\n\nparts line\n\n## 18. Outlooks\n\noutlook line\n\n' +
          '## 19. Building over the limit\n\nbonus line\n\n## 20. Funding dates\n\ndates line\n'
      )
    ).toBe(true);
    expect(md.indexOf("## 16. The developer's choice")).toBeLessThan(
      md.indexOf('## 17. Cost parts')
    );
  });

  it('writes no new-fit section whose hook has no lines', async () => {
    h.bonusLines = ['bonus line'];
    const md = (await calibrate(miniCalInput(), FIXTURE_CAL)).reportMd;
    expect(md).toContain('## 19. Building over the limit\n\nbonus line\n');
    for (const heading of ['## 17. Cost parts', '## 18. Outlooks', '## 20. Funding dates']) {
      expect(md).not.toContain(heading);
    }
  });

  it("passes choiceRecords' records to fitBonus and overLimitTargets and writes fitBonus' object", async () => {
    h.bonus = M;
    h.overLimit = OL;
    const out = await calibrate(miniCalInput(), FIXTURE_CAL);
    expect(Array.isArray(h.seen.bonus)).toBe(true);
    expect(h.seen.overLimit).toBe(h.seen.bonus);
    // Every record choiceRecords returns: in the likelihood, over its limit, with no option, or
    // in the affordable cohort left out under 'most-homes'.
    expect((h.seen.bonus as ChoiceRecord[]).length).toBe(
      out.counts['calibration.choice.records'] +
        out.counts['calibration.choice.excludedOver'] +
        out.counts['calibration.choice.noOption'] +
        out.counts['calibration.choice.affordableLeftOut']
    );
    expect(out.calibration.bonus).toBe(M);
    expect(out.bonus).toBe(M);
    expect(out.targets.overLimit).toBe(OL);
  });

  it('with no enrichment files the calibration writes the neutral parts and today-holds', async () => {
    const input = miniCalInput();
    const out = await calibrate(input, FIXTURE_CAL);
    expect(out.calibration.choice!.parts).toEqual(NEUTRAL_COST_PARTS);
    expect(out.costParts).toEqual(NEUTRAL_COST_PARTS);
    expect(out.calibration.outlooks!.default).toBe('today-holds');
    expect(out.outlooks).toBe(out.calibration.outlooks);
    expect(out.calibration.bonus).toBeUndefined();
    expect('bonus' in out.calibration).toBe(false);
    expect(out.calibration.baselineFunding!.check.record).toBeUndefined();
    expect(out.fundingRecord).toBeUndefined();
    expect(out.fundingDates).toEqual({});
    expect(out.fundingBounds).toEqual(fundingBoundsOf(input.funding));
    expect(out.startResponse.model).toBe(out.calibration.initiation);
    expect(calibrationHookProblems(out)).toEqual([]);
  });
});

describe('the profile on the output', () => {
  it("carries 'fixture' on the fixture profile and 'live' on a live profile", async () => {
    expect((await calibrate(miniCalInput(), FIXTURE_CAL)).profile).toBe('fixture');
    const live = await calibrate(miniCalInput(), { ...FIXTURE_CAL, name: 'live' });
    expect(live.profile).toBe('live');
  });
});

describe('the problems hooks gate the build', () => {
  it("a problems hook's sentence fails the build", async () => {
    h.bonusProblems = ['bonus is wrong'];
    const out = await calibrate(miniCalInput(), FIXTURE_CAL);
    expect(calibrationHookProblems(out)).toEqual(['bonus is wrong']);

    // Through the build's path: writeCalibration's checks into checkDataset (build.ts).
    const mini = join(import.meta.dirname, '../fixtures/mini');
    const lockPath = join(mini, 'sources.lock.json');
    const newest = Math.max(...readLock(lockPath).sources.map((s) => Date.parse(s.retrievedAt)));
    const { results } = await build({
      lockPath,
      rawDir: join(mini, 'raw'),
      rawByName: true,
      outRoot: tmp('sfh-hooks-out-'),
      derivedRoot: tmp('sfh-hooks-derived-'),
      datasetVersion: 'fixture-0',
      builtAt: new Date(newest).toISOString(),
      profile: FIXTURE_PROFILE,
      skipTiles: true
    });
    expect(results.find((r) => r.id === 'V42')).toEqual({
      id: 'V42',
      ok: false,
      detail: 'bonus is wrong'
    });
    expect(results.filter((r) => !r.ok).map((r) => r.id)).toEqual(['V42']);
  });
});
