import { describe, expect, it } from 'vitest';
import { DECKS_FILES, DECKS_ID, decksFileOf, parseDeckLines } from '../lib/decks/artifact';
import type { DeckLine } from '../lib/decks/artifact';
import type { LockEntry } from '../lib/lock';

const LINE: DeckLine = {
  id: 'w1+w2',
  structure: 'golden-gate-bridge',
  paint: 'highway',
  slab: true,
  rule: 'measured',
  stations: [
    [-122.42, 37.76, 29.2, 8, 7.5],
    [-122.419, 37.76, 30, 8, 7.5]
  ],
  approaches: [[[-122.4201, 37.76, 29.1]], []],
  square: [false, true]
};

describe('bridge-decks artifact', () => {
  it('reads back what it wrote, and refuses a line of one station or an unknown paint or rule', () => {
    const lines = [LINE, { ...LINE, id: 'w3', structure: null, slab: false }];
    expect(parseDeckLines(JSON.parse(JSON.stringify(lines)))).toEqual(lines);
    const refused: [object, RegExp][] = [
      [{ stations: LINE.stations.slice(0, 1) }, /stations/],
      [{ paint: 'motorway' }, /paint/],
      [{ rule: 'guessed' }, /rule/]
    ];
    for (const [over, names] of refused)
      expect(() => parseDeckLines([LINE, { ...LINE, ...over }])).toThrow(names);
    expect(() => parseDeckLines({ lines })).toThrow();
  });

  it('finds the locked lines by name or by hash, and none without the entry', () => {
    const file = {
      url: `derived:${DECKS_FILES.decks}`,
      sha256: 'abc',
      bytes: 1,
      archiveKey: 'sources/abc.json',
      name: DECKS_FILES.decks
    };
    const entry: LockEntry = {
      id: DECKS_ID,
      files: [file],
      retrievedAt: '2026-10-10T00:00:00.000Z',
      upstreamVersion: '',
      rowCount: 1,
      license: 'ODbL-1.0',
      homepage: ''
    };
    expect(decksFileOf({ sources: [entry] }, '/raw', false)).toBe('/raw/abc');
    expect(decksFileOf({ sources: [entry] }, '/raw', true)).toBe('/raw/bridge-decks/decks.json');
    expect(decksFileOf({ sources: [] }, '/raw', true)).toBeNull();
    expect(() => decksFileOf({ sources: [{ ...entry, files: [] }] }, '/raw', true)).toThrow(
      /lists no bridge-decks\/decks\.json/
    );
  });
});
