// Names, in every shape file, the parts that stand past the building's space, so that the boundary
// holds what comes after it. It says nothing of whether they should. Runs once; goes when the old
// tower tools do.
//
//   npx tsx pipeline/assayer/name-outside.ts
import { join, resolve } from 'node:path';
import { writeFileAtomic } from '../lib/atomic.js';
import { sharedCache } from '../lib/cache-root.js';
import { partsOutside, spaceOf } from '../lib/towers/boundary.js';
import { formatShapeFile, readShapeFiles, shapeFileName, TOWERS_DIR } from '../lib/towers/shape.js';
import { replacedBy, siteOf } from '../lib/towers/site.js';
import { solidMeshes } from '../lib/towers/solids.js';
import { openCity } from '../steps/towers-building.js';

const WHY = 'It stood here before models had a boundary. Not looked at since.';

const ROOT = resolve(import.meta.dirname, '../..');
const cache = sharedCache();
const db = await openCity(
  {
    lockPath: join(ROOT, 'pipeline/sources.lock.json'),
    rawDir: cache.raw,
    byName: false,
    repoRoot: ROOT,
    err: console.error
  },
  join(cache.root, 'assayer/city')
);
let [files, entries] = [0, 0];
for (const [bid, file] of readShapeFiles(TOWERS_DIR)) {
  const space = spaceOf(await siteOf(db, bid, replacedBy(file)), file.frame);
  const known = file.outside ?? [];
  const parts = partsOutside(solidMeshes(file.shape), space).filter(
    ({ part }) => !known.some((entry) => entry.part === part)
  );
  if (!parts.length) continue;
  const outside = [...known, ...parts.map(({ part }) => ({ part, why: WHY }))];
  const name = shapeFileName(file);
  writeFileAtomic(join(TOWERS_DIR, name), formatShapeFile({ ...file, outside }));
  const [{ part, furthestM }] = parts;
  console.log(`${name}: ${parts.length} part(s), the furthest ${part}, ${furthestM.toFixed(2)} m`);
  files++;
  entries += parts.length;
}
db.close();
console.log(`${files} files given ${entries} entries`);
