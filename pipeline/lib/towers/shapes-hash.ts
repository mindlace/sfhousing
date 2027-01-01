// What the building-solids artifact records of the hand-made shapes it was made with. Apart from
// lib/solids/artifact.ts, which is in the map group's key: nothing here is to be in it.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from '../lock.js';
import { drawnShape } from './comparison.js';
import { readShapeFiles, TOWERS_DIR, type ShapeFile } from './shape.js';

/** The folder of the shape files: the committed ones, or the mini fixture's. */
export const shapesDirOf = (fixture = false): string =>
  fixture ? join(import.meta.dirname, '../../test/fixtures/mini/towers') : TOWERS_DIR;

/** The shape files of a folder by building; one that is not there holds none. Throws at a bad file. */
export const shapesIn = (dir: string): Map<string, ShapeFile> =>
  existsSync(dir) ? readShapeFiles(dir) : new Map<string, ShapeFile>();

/** Why the file's shape is not drawn, null when it is; `not scored` for one that no run can take. */
function keptOff(file: ShapeFile): string | null {
  if (!file.comparison && file.review?.verdict !== 'worse') return 'not scored';
  return drawnShape(file).fallback?.fallback ?? null;
}

/**
 * sha256 of the hand-made shapes as the solids take them: by building, each file without its review
 * and its comparison, and which of the two shapes they say is drawn. So a better score, or other
 * words in a review, make no solids old.
 */
export function shapesHash(shapes: ReadonlyMap<string, ShapeFile>): string {
  const hash = createHash('sha256');
  for (const bid of [...shapes.keys()].sort()) {
    const file = shapes.get(bid)!;
    const { review: _review, comparison: _comparison, ...shape } = file;
    hash.update(`${canonicalJson([bid, shape, keptOff(file)])}\n`);
  }
  return hash.digest('hex');
}

/** `shapesHash` of the tree's files, '' when one of them cannot be read: `solids` then says why. */
export function shapesHashNow(fixture = false): string {
  try {
    return shapesHash(shapesIn(shapesDirOf(fixture)));
  } catch {
    return '';
  }
}
