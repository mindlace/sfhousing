// A shape file put in place of the one it was made from.
import { join } from 'node:path';
import { writeFileAtomic } from '../lib/atomic.js';
import { canonicalJson } from '../lib/lock.js';
import { formatShapeFile, shapeFileName, type ShapeFile } from '../lib/towers/shape.js';
import { readShape, Refused } from './buildings.js';

/** Writes a file in place of the one it was made from; refuses when that has changed meanwhile. */
export function replaceShape(dir: string, file: ShapeFile, made: ShapeFile, work: string): void {
  const name = shapeFileName(file);
  if (canonicalJson(readShape(dir, name)) !== canonicalJson(file))
    throw new Refused(`${name}: changed while it was ${work}, so nothing is written`, 1);
  writeFileAtomic(join(dir, name), formatShapeFile(made));
}
