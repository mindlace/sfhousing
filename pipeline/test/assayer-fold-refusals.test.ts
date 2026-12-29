// The two refusals of `fold` that no file brings about, each with what would bring it about made to.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Refused } from '../assayer/buildings';
import { foldFile } from '../assayer/fold-file';
import type { Duck } from '../lib/duck';
import { foldSolids } from '../lib/towers/items/fold';
import type { Item } from '../lib/towers/items/types';
import { formatShapeFile, parseShapeFile, type ShapeFile } from '../lib/towers/shape';
import { movedDeeper } from '../lib/towers/surface';

vi.mock('../lib/towers/items/fold', { spy: true });
vi.mock('../lib/towers/surface', { spy: true });
// no city is read and nothing is checked: the file is sound
vi.mock('../lib/towers/site', () => ({ siteOf: async () => ({}), replacedBy: () => [] }));
vi.mock('../assayer/check', () => ({
  checkShape: async () => ({ ok: true, lines: [], mesh: { indices: [0, 0, 0] } })
}));

const NAME = '0001_a.json';
const post = (name: string, x: number) => ({ name, box: [x, 0, 0, x + 1, 1, 5] });
const FILE = {
  format: 'sfh-shape/2',
  bid: 'a',
  lots: ['0001'],
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: [52815.284, 28415.071], angle: 44.9 },
  pastFootprintM: 0,
  shape: { solids: [post('fin 1', 0), post('fin 2', 2), post('fin 3', 4)] }
};

let dir: string;
let file: ShapeFile;
let text: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'fold-'));
});
afterAll(() => rmSync(dir, { recursive: true }));
beforeEach(() => {
  vi.mocked(foldSolids).mockClear();
  file = parseShapeFile(JSON.stringify(FILE), NAME);
  text = formatShapeFile(file);
  writeFileSync(join(dir, NAME), text);
});

/** Fails unless fold refuses with this, exit 1, and leaves the file's bytes. */
async function expectRefused(message: string): Promise<void> {
  const said = await foldFile({} as Duck, dir, file).catch((e: unknown) => e);
  expect(said).toBeInstanceOf(Refused);
  expect(said).toMatchObject({ code: 1, message: expect.stringContaining(message) });
  expect(readFileSync(join(dir, NAME), 'utf8')).toBe(text);
}

describe('fold', () => {
  it.each<[string, Item[]]>([
    ['one is dropped', [post('fin 1', 0), post('fin 2', 2)] as Item[]],
    ['one is moved', [post('fin 1', 0), post('fin 2', 2), post('fin 3', 4.5)] as Item[]]
  ])('refuses a file that would come to other solids: %s', async (_, items) => {
    vi.mocked(foldSolids).mockReturnValueOnce(items);
    await expectRefused(`${NAME}: would come to other solids, so nothing is written`);
  });

  it('refuses a file whose surface would move', async () => {
    vi.mocked(movedDeeper).mockResolvedValueOnce([[1, 2, 3]]);
    await expectRefused(
      `${NAME}: its surface would move by over 5 mm at 1.00, 2.00, 3.00, so nothing is written`
    );
  });
});
