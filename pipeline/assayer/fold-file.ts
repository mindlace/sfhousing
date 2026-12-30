// A version 2 shape file written again as version 3, its copies as repeats.
import type { Duck } from '../lib/duck.js';
import { canonicalJson } from '../lib/lock.js';
import { foldSolids } from '../lib/towers/items/fold.js';
import { entriesOf } from '../lib/towers/items/write-out.js';
import { shapeMesh } from '../lib/towers/join.js';
import {
  formatShapeFile,
  parseShapeFile,
  SHAPE_FORMAT,
  shapeFileName,
  shapeHash,
  type DrawnBy,
  type Shape,
  type ShapeFile
} from '../lib/towers/shape.js';
import { replacedBy, siteOf } from '../lib/towers/site.js';
import { movedDeeper } from '../lib/towers/surface.js';
import { alsoDrawn, Refused, shapesIn } from './buildings.js';
import { checkShape } from './check.js';
import { replaceShape } from './review-file.js';

/** Metres the surface may move, as far as cleaning may: the solids are joined in another order. */
const MOST_MOVED_M = 0.005;

/** The solids by their numbers alone, in one order however the file has them. */
const numbersOf = ({ solids }: Shape): string =>
  solids
    .map(({ name: _name, items: _items, label: _label, basis: _basis, ...numbers }) =>
      canonicalJson(numbers)
    )
    .sort()
    .join('\n');

/**
 * What was found of the file, for the same solids as another file and mesh: a review and a
 * comparison of what was there are of the folded file too, and old ones stay old.
 */
function foundOf(
  folded: ShapeFile,
  file: ShapeFile,
  triangles: number
): Pick<ShapeFile, 'review' | 'comparison'> {
  const [was, is] = [shapeHash(file), shapeHash(folded)];
  const renewed = <H extends { shape: string }>(hashes: H): H =>
    hashes.shape === was ? { ...hashes, shape: is } : hashes;
  const { review, comparison } = file;
  return {
    review: review && { ...review, hashes: renewed(review.hashes) },
    comparison: comparison && {
      ...comparison,
      hashes: renewed(comparison.hashes),
      model: { ...comparison.model, triangles }
    }
  };
}

/**
 * Writes the file in place of itself, folded, and gives the line that says so. Refuses, with nothing
 * written, a file of version 3, one that would come to other solids, have a fault or have its
 * surface moved, and one that has changed meanwhile.
 */
export async function foldFile(db: Duck, towersDir: string, file: ShapeFile): Promise<string> {
  const name = shapeFileName(file);
  const refuse = (why: string) => new Refused(`${name}: ${why}`, 1);
  if (file.format === SHAPE_FORMAT) throw refuse('is version 3 already, so nothing is written');

  const { solids } = file.shape;
  const outside = file.outside?.map(({ part }) => part);
  const described = { solids: foldSolids(solids, outside) };
  // as its text is read again
  const text = formatShapeFile({ ...file, format: SHAPE_FORMAT, described });
  const folded = parseShapeFile(text, name);
  if (numbersOf(folded.shape) !== numbersOf(file.shape))
    throw refuse('would come to other solids, so nothing is written');

  const site = await siteOf(db, file.bid, replacedBy(file));
  const files = new Map<string, DrawnBy>(shapesIn(towersDir).files).set(file.bid, file);
  const twice = alsoDrawn(files, file.bid);
  const { ok, lines, mesh } = await checkShape(db, folded, site, twice);
  if (!ok || !mesh) {
    const faults = lines.filter((line) => line.startsWith('  FAULT'));
    const said = `has a fault, so nothing is written: scripts/assay try ${file.bid} tells more`;
    throw refuse([said, ...faults].join('\n'));
  }
  if (file.join !== false) {
    const [at] = await movedDeeper(mesh, await shapeMesh(file), MOST_MOVED_M);
    if (at) {
      const place = at.map((v) => v.toFixed(2)).join(', ');
      throw refuse(`its surface would move by over 5 mm at ${place}, so nothing is written`);
    }
  }

  const found = foundOf(folded, file, mesh.indices.length / 3);
  replaceShape(towersDir, file, { ...folded, ...found }, 'folded');
  const entries = entriesOf(described);
  return entries < solids.length
    ? `${name}: ${solids.length} solids, now ${entries} entries`
    : `${name}: no repeats found, now version 3`;
}
