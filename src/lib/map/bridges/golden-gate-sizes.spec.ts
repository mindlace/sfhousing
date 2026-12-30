import { describe, expect, it } from 'vitest';
import { guesses, roadZ, SIZES } from './golden-gate-sizes';

describe('the Golden Gate table of sizes', () => {
  it('every group says where it comes from', () => {
    for (const [name, group] of Object.entries(SIZES)) {
      expect(['scan', 'drawing', 'decks', 'fit', 'guess'], name).toContain(group.source);
      expect(group.from, name).not.toBe('');
    }
  });

  it('the road is where the scan has it', () => {
    // GG "Frame"
    const scan: [u: number, z: number][] = [
      [-1090, 63.2],
      [-985, 66.3],
      [-640, 74.9],
      [-320, 79.8],
      [0, 81.64],
      [320, 80.1],
      [640, 74.95],
      [985, 66.4],
      [1090, 66.9]
    ];
    for (const [u, z] of scan) expect(Math.abs(roadZ(u) - z), `u ${u}`).toBeLessThan(0.3);
  });

  it('names the tower sizes that GG and PUB do not state as guesses', () => {
    for (const name of ['platformDeep', 'bracingStrutEnds', 'strutEnds', 'haunchPairing'])
      expect(guesses()).toContain(name);
    for (const name of [
      'platform',
      'caps',
      'struts',
      'piers',
      'fender',
      'footbridge',
      'bracingCrossEnds'
    ])
      expect(guesses()).not.toContain(name);
    expect(SIZES.pierFoot.source).toBe('fit');
    expect(SIZES.bracingCrossEnds.from).toContain('GG 1');
  });

  it('names its guesses', () => {
    expect(guesses()).toContain('bracingMembers');
    expect(guesses()).not.toContain('legs');
    // sizes of the spans that neither GG nor PUB states
    for (const name of [
      'cableHousingEnds',
      'cableStations',
      'ropeFoot',
      'trussEnds',
      'trussWeb',
      'trussWestOut'
    ])
      expect(guesses()).toContain(name);
    for (const name of ['cableCurve', 'cable', 'cableWidth', 'cableEnds', 'ropes', 'truss'])
      expect(guesses()).not.toContain(name);
  });

  it('names the guesses of the two ends', () => {
    for (const name of [
      'archStruts',
      'archMembers',
      'archFeetUnseen',
      'archTrussChord',
      'pylonSouthMiddle',
      'pylonN1Middle',
      'northWallsUnseen',
      'northThirdWestLegs',
      // GG 5c
      'southTrussAtA',
      'southTrussBars',
      'southTrussTopFoot',
      'southWeb',
      'southBracingUnseen',
      'northTrussBars',
      'northLegMembers'
    ])
      expect(guesses()).toContain(name);
    for (const name of [
      'arch',
      'archInner',
      'archBars',
      'archEndBars',
      'archEndPosts',
      'archFeet',
      'archTruss',
      'pylonSouthMiddleBlock',
      'pylonSouthAxis',
      'pylonSouthNotches',
      'pylonN2Seat',
      'pylonN2Wall',
      'southHousingBlocks',
      'northWalls',
      'northBracing',
      'pylonS1',
      'pylonS2',
      'pylonN1',
      'pylonN2',
      'southHousing',
      'northHousing',
      'southLegs',
      'northLegs',
      'northTrussWest'
    ])
      expect(guesses()).not.toContain(name);
    // fitted to the drawn road and ground, the scan's own figures kept beside them
    for (const name of [
      'archFeetTop',
      'southHousingRoof',
      'northHousingTop',
      'northWallsTop',
      'northTrussWestOut',
      'northTrussUnderSlab'
    ] as const)
      expect(SIZES[name].source, name).toBe('fit');
    expect([SIZES.southHousing.top, SIZES.archFeet.top]).toEqual([27.55, 9.3]);
    expect(SIZES.southTrussHeights.from).toMatch(/east .* guess/);
  });
});
