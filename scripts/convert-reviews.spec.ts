// The conversion of shape files with scores into ones with a review, on made files in a folder.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalJson } from '../pipeline/lib/lock';
import { outsideHash } from '../pipeline/lib/towers/review';
import {
  formatShapeFile,
  parseShapeFile,
  shapeHash,
  type ShapeFile
} from '../pipeline/lib/towers/shape';
import { main } from './convert-reviews';

type Fields = Record<string, unknown>;

const POINTS = 'b'.repeat(64);
const TODAY = '2026-12-29';
const SPOTTED = '5ee5ef5d-8f72-4605-ba04-b81bc0738d4a';
const HELD_BACK = '427bb0ab-ebb1-47ef-a757-fbf107ca7415';
const ZOO = '23df32ff-b609-4c07-b9c0-56a0d833fbcc';

let dir: string;
let out: string[];
let err: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'convert-reviews-'));
  [out, err] = [[], []];
  vi.spyOn(console, 'log').mockImplementation((line: string) => void out.push(line));
  vi.spyOn(console, 'error').mockImplementation((line: string) => void err.push(line));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const sha256 = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');

/** A file as it was before there was a review, its scores of the shape it holds. */
function old(bid: string, over: Fields = {}, scores: Fields = {}): Fields {
  const file: Fields & { outside?: unknown } = {
    format: 'sfh-shape/2',
    bid,
    lots: ['0001'],
    sources: ['LiDAR'],
    guesses: [],
    frame: { crs: 'EPSG:7131', origin: [1.5, 2.25], angle: 10 },
    pastFootprintM: 1.2,
    ...over
  };
  // the keys in the old format's order, as `score` wrote them
  const { outside: _, ...hashed } = { ...file, shape: SHAPE } as Fields;
  return {
    ...file,
    shape: SHAPE,
    scores: {
      hashes: { shape: sha256(hashed), today: 'a'.repeat(64), points: POINTS },
      points: 5000,
      today: { wallM: 1, roofM: 1, triangles: 12 },
      model: { wallM: 0.5, roofM: 0.5, triangles: 12 },
      pastFootprintM: 1.2,
      pastSupportM: null,
      pastSilentShare: null,
      ...scores
    }
  };
}
const SHAPE = { solids: [{ name: 'tower', box: [0, 0, 0, 10, 10, 30] }] };
const LOST = { model: { wallM: 0.5, roofM: 1, triangles: 12 } };
const ACCEPTED = { accepted: 'owner, 2026-12-23' };

const nameOf = ({ bid }: Fields) => `0001_${String(bid)}.json`;
const pathOf = (file: Fields) => join(dir, nameOf(file));
const textOf = (file: Fields) => readFileSync(pathOf(file), 'utf8');
const readBack = (file: Fields): ShapeFile => parseShapeFile(textOf(file), nameOf(file));
const convert = (...files: Fields[]): number => {
  for (const file of files) writeFileSync(pathOf(file), JSON.stringify(file, null, 2));
  return main([dir], TODAY);
};

describe('convert-reviews', () => {
  it('makes the owner’s acceptance a draw by the owner, with its date and the points hash that was there', () => {
    const outside = [{ part: 'tower', why: 'the mapped lot stops short of it' }];
    const file = old('a', { ...ACCEPTED, outside }, LOST);
    expect(convert(file)).toBe(0);
    const now = readBack(file);
    expect(now.review).toEqual({
      verdict: 'draw',
      by: 'owner',
      date: '2026-12-23',
      why: 'accepted before there was a review',
      evidence: 'lidar',
      hashes: { shape: shapeHash(now), outside: outsideHash(now), points: POINTS }
    });
    expect(out).toEqual(['1 files: 1 draw by owner, 0 not reviewed']);
  });

  it('writes the file as the format has it, with nothing but the old keys gone', () => {
    const file = old('a', ACCEPTED);
    writeFileSync(pathOf(file), formatShapeFile(file as unknown as ShapeFile));
    const solid = /^ +\{"name":"tower".*$/m.exec(textOf(file))![0];
    expect(main([dir], TODAY)).toBe(0);
    const now = readBack(file);
    expect(textOf(file)).toBe(formatShapeFile(now));
    expect(textOf(file)).toContain(solid);
    const { scores: _s, accepted: _a, pastFootprintM: _p, ...rest } = file;
    const { review: _r, ...kept } = now;
    expect(kept).toEqual(rest);
  });

  it('leaves a file that won the contest without a review', () => {
    const low = { today: { wallM: null, roofM: 1, triangles: 1 }, model: { wallM: null, roofM: 0.5, triangles: 1 } }; // prettier-ignore
    const [won, lowOne] = [old('a'), old('b', {}, low)];
    const { scores: _, ...unscored } = old('c');
    expect(convert(won, lowOne, unscored)).toBe(0);
    for (const file of [won, lowOne, unscored]) expect(readBack(file).review).toBeUndefined();
    expect(out).toEqual(['3 files: 3 not reviewed']);
  });

  it('makes a file that lost, and that nobody accepted, unsure by an agent, and names it', () => {
    const [lost, zoo, bare] = [
      old('a', {}, LOST),
      old(ZOO, {}, LOST),
      old('c', {}, { pastSupportM: 1.4, pastSilentShare: 1 })
    ];
    expect(convert(lost, zoo, bare)).toBe(0);
    expect(readBack(lost).review).toMatchObject({
      verdict: 'unsure',
      by: 'agent',
      date: TODAY,
      why: "it was no closer to the points than today's shape on its roof error, and nobody has looked at it since",
      hashes: { shape: shapeHash(readBack(lost)), points: POINTS }
    });
    expect(readBack(zoo).review).toMatchObject({
      verdict: 'unsure',
      by: 'agent',
      why: expect.stringContaining('an earth roof under trees')
    });
    expect(readBack(bare).review?.why).toMatch(/walls past the footprint/);
    expect(out).toEqual([
      expect.stringMatching(/^0001_23df32ff.*: unsure: .*earth roof/),
      expect.stringMatching(/^0001_a\.json: unsure: .*roof error/),
      expect.stringMatching(/^0001_c\.json: unsure: .*walls past/),
      '3 files: 3 unsure, 0 not reviewed'
    ]);
  });

  it('gives 427bb0ab fix by the owner, and 5ee5ef5d its word on the two rooftop structures', () => {
    const [heldBack, spotted] = [old(HELD_BACK, {}, LOST), old(SPOTTED, ACCEPTED, LOST)];
    expect(convert(heldBack, spotted)).toBe(0);
    expect(readBack(heldBack).review).toMatchObject({
      verdict: 'fix',
      by: 'owner',
      date: '2026-12-26',
      why: 'the raised edge at the north end is missing; the owner finds the roof otherwise right'
    });
    expect(readBack(spotted).review).toMatchObject({
      verdict: 'draw',
      by: 'owner',
      date: '2026-12-23',
      why: "accepted; its two rooftop structures, 24 m over the shed's roof, are left out on the owner's word"
    });
    expect(out).toEqual(['2 files: 1 draw by owner, 1 fix by owner, 0 not reviewed']);
  });

  it('keeps a verdict whose scores were old, with hashes that count as old', () => {
    const stale = old('a', ACCEPTED);
    stale.guesses = [{ what: 'the core', why: 'no point reaches it' }];
    const { scores: _, ...unscored } = old('b', ACCEPTED);
    expect(convert(stale, unscored)).toBe(0);
    const [ofStale, ofUnscored] = [readBack(stale), readBack(unscored)];
    expect(ofStale.review).toMatchObject({ verdict: 'draw', by: 'owner' });
    const before = (stale.scores as { hashes: { shape: string } }).hashes.shape;
    expect(ofStale.review!.hashes.shape).toBe(before);
    expect(ofStale.review!.hashes.shape).not.toBe(shapeHash(ofStale));
    expect(ofUnscored.review!.hashes).toMatchObject({
      shape: '0'.repeat(64),
      points: '0'.repeat(64)
    });
  });

  it('leaves a converted file byte for byte, and keeps a review that is there beside old keys', () => {
    const files = [old('a', ACCEPTED), old('b')];
    expect(convert(...files)).toBe(0);
    const before = files.map(textOf);
    const { review } = readBack(files[0]);
    const both = { ...old('c', {}, LOST), review: { ...review, verdict: 'worse', by: 'agent' } };
    writeFileSync(pathOf(both), JSON.stringify(both));
    expect(main([dir], TODAY)).toBe(0);
    expect(files.map(textOf)).toEqual(before);
    expect(readBack(both).review).toEqual(both.review);
    expect(out.at(-1)).toBe('3 files: 1 draw by owner, 1 worse, 1 not reviewed');
  });

  it('keeps the owner’s file that is not joined, which has to have a review', () => {
    const file = old('a', { ...ACCEPTED, join: false });
    expect(convert(file)).toBe(0);
    expect(readBack(file)).toMatchObject({ join: false, review: { by: 'owner' } });
    expect(readBack(file).review!.hashes.shape).toBe(shapeHash(readBack(file)));
  });

  it('keeps what it does not know as it is written: a later format, its items and its numbers', () => {
    const shape = '{ "items": [ {"name":"hall", "wide":10.0,  "note":"a \\"}, {\\" in a text"} ] }';
    const text = `{
  "format": "sfh-shape/4",
  "bid": "a",
  "lots": ["0001"],
  "pastFootprintM": 0.5,
  "accepted": "owner, 2026-12-25",
  "shape": ${shape},
  "described": {"groups":[1.50, 2e1]}
}
`;
    writeFileSync(join(dir, '0001_a.json'), text);
    expect(main([dir], TODAY)).toBe(0);
    const now = readFileSync(join(dir, '0001_a.json'), 'utf8');
    expect(now).toContain(`"shape": ${shape},\n  "described": {"groups":[1.50, 2e1]},\n  "review"`);
    expect(Object.keys(JSON.parse(now) as Fields)).toEqual([
      'format',
      'bid',
      'lots',
      'shape',
      'described',
      'review'
    ]);
  });

  it('converts a version 3 file too, whose verdict stays of the shape that is there', () => {
    const keys = { ...ACCEPTED, pastFootprintM: 1.2 };
    const { scores: _, ...bare } = old('a', { ...keys, format: 'sfh-shape/3' });
    const read = parseShapeFile(
      JSON.stringify({ ...bare, accepted: undefined, pastFootprintM: undefined }),
      '0001_a.json'
    );
    const file = old(
      'a',
      { ...keys, format: 'sfh-shape/3' },
      {
        hashes: { shape: shapeHash({ ...read, ...keys }), today: 'a'.repeat(64), points: POINTS }
      }
    );
    expect(convert(file)).toBe(0);
    const now = readBack(file);
    expect(now.format).toBe('sfh-shape/3');
    expect(now.review).toMatchObject({ verdict: 'draw', by: 'owner' });
    expect(now.review!.hashes.shape).toBe(shapeHash(now));
  });

  it('converts every other file when one cannot be read, names that one and exits 1', () => {
    writeFileSync(join(dir, '0000_half.json'), '{ "format": ');
    writeFileSync(join(dir, '0000_list.json'), '[]');
    mkdirSync(join(dir, 'views'));
    writeFileSync(join(dir, 'README.md'), 'no shape');
    const whose = old('b', { accepted: 'a visitor, 2026-12-23' });
    const file = old('a', ACCEPTED);
    expect(convert(file, whose)).toBe(1);
    expect(readBack(file).review).toBeDefined();
    expect(err).toEqual([
      expect.stringMatching(/^0000_half\.json: /),
      '0000_list.json: not an object',
      expect.stringMatching(/^0001_b\.json: .*a visitor, 2026-12-23/)
    ]);
    expect(textOf(whose)).toBe(JSON.stringify(whose, null, 2));
    expect(out).toEqual(['4 files: 1 draw by owner, 0 not reviewed, 3 not converted']);
  });

  it('names a file that is still refused after the conversion, leaves it as it was and exits 1', () => {
    const accepted = old('a', { ...ACCEPTED, sources: [] });
    const unaccepted = old('b', { colour: 'red' });
    // nobody has accepted it, so it gets no review by the owner
    const notJoined = old('c', { join: false });
    // of both versions of the format
    const third = old('f', { format: 'sfh-shape/3', lots: [] });
    const { scores: _s, pastFootprintM: _p, ...current } = old('d', { lots: [] });
    const good = old('e', ACCEPTED);
    const refused = [accepted, unaccepted, notJoined, current, third];
    expect(convert(...refused, good)).toBe(1);
    expect(err).toEqual([
      expect.stringMatching(/^0001_a\.json:\s+no sources$/),
      expect.stringMatching(/^0001_b\.json:\s+unknown key "colour"$/),
      expect.stringMatching(/^0001_c\.json:\s+join: false .*owner/),
      expect.stringMatching(/^0001_d\.json:\s+no lots$/),
      expect.stringMatching(/^0001_f\.json:\s+no lots$/)
    ]);
    for (const file of refused) expect(textOf(file)).toBe(JSON.stringify(file, null, 2));
    expect(readBack(good).review).toBeDefined();
    expect(out).toEqual(['6 files: 1 draw by owner, 0 not reviewed, 5 not converted']);
  });

  it('exits 2 on a folder that is not there', () => {
    expect(main([join(dir, 'none')], TODAY)).toBe(2);
    expect(err.join()).toMatch(/none/);
  });
});
