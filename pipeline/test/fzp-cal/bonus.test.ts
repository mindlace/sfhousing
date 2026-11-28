// The density bonus's law file, its room and the Local Program finding (bonus-fit spec, the room
// and the Local Program).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseBonusLaw, type BonusLawFile } from '../../enrichment/bonus-law-schema';
import { RESEARCH_NOTE, roomOf, stacksOf } from '../../lib/fzp-cal/bonus';
import { CalibrationError } from '../../lib/fzp-cal/types';

const BONUS_LAW_PATH = resolve(__dirname, '../../enrichment/bonus-law.json');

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
    section: '65915(f)(3)(D)(i)',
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
    section: 'Sec. 206.10',
    url: 'https://example.org/ordinance',
    retrieved: '2026-11-27',
    quote: 'A quoted sentence.',
    finding
  };
}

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
