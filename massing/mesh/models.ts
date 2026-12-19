import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fnv1a32 } from '../../src/lib/generator/seed';
import { homesWanted } from '../judge/fitted';
import { foldsFor } from '../judge/run';
import { buildLayout, type Prism } from '../layout/build';
import { layoutOf, sidesOfSource } from '../layout/read';
import { CannotRun } from '../lib/cannot-run';
import type { Lot, Population } from '../population/types';
import type { Strategy } from '../strategies/types';
import { writeGlb } from './glb';
import { meshOfPrisms, toModelSpace, triangleCount } from './make';
import type { ModelMesh } from './types';

export interface ModelEntry {
  lotId: string;
  /** The absolute path of the lot's file. */
  file: string;
  /** The lot's label point, `[lng, lat]`: where the mesh's origin goes on the map. */
  anchor: [number, number];
  triangles: number;
}

/**
 * `<dir>/<lot>.glb` for each lot and `<dir>/models.json` (the entries); and the lines to paste in
 * the browser's console on a dev server (`__sfhMap`, docs/dev/mesh-lots.md): a camera line, then
 * one `models.assign` a lot, naming `<servedAt>/<lot>.glb`, the path the dev server serves `dir`
 * at.
 */
export function writeModels(
  dir: string,
  servedAt: string,
  entries: readonly { lot: Lot; mesh: ModelMesh }[]
): { entries: ModelEntry[]; paste: string[] } {
  mkdirSync(dir, { recursive: true });
  const written: ModelEntry[] = entries.map(({ lot, mesh }) => {
    const file = resolve(join(dir, `${lot.id}.glb`));
    writeFileSync(file, writeGlb(mesh));
    return {
      lotId: lot.id,
      file,
      anchor: [lot.labelLngLat[0], lot.labelLngLat[1]],
      triangles: triangleCount(mesh)
    };
  });
  writeFileSync(join(dir, 'models.json'), JSON.stringify(written, null, 2) + '\n');
  const paste: string[] = [];
  if (written.length) {
    const [lng, lat] = written[0].anchor;
    paste.push(`__sfhMap.map.jumpTo({ center: [${lng}, ${lat}], zoom: 18, pitch: 60 })`);
  }
  for (const e of written)
    paste.push(
      `__sfhMap.models.assign('${e.lotId}', '${servedAt}/${e.lotId}.glb', ` +
        `{ anchor: [${e.anchor[0]}, ${e.anchor[1]}], bearingDeg: 0, scale: 1 })`
    );
  return { entries: written, paste };
}

/** What `meshOfLot` makes a mesh of: a strategy, the real building, or its layout built again. */
export type LotMeshMode = Strategy | 'copy' | 'round-trip';

/**
 * One population lot's mesh in model space: the strategy's own mesh (its solids as prisms when it
 * gave none; run as the judge runs it, on the lot's fold and its seed 0), the real building's
 * columns (`copy`), or the building read into its layout and built again unmirrored
 * (`round-trip`).
 */
export function meshOfLot(pop: Population, mode: LotMeshMode, lotId: string): ModelMesh {
  const folds = foldsFor(pop);
  const fold = folds.find((f) => f.hidden.some((b) => b.id === lotId));
  const building = fold?.hidden.find((b) => b.id === lotId);
  if (!fold || !building) throw new CannotRun(`no building on lot ${lotId} in the population`);
  const { lot } = building;
  if (mode === 'copy')
    return toModelSpace(
      meshOfPrisms(
        building.massing.columns.map((c, partIndex) => ({
          rings: c.rings,
          bottomM: 0,
          topM: c.topM,
          partIndex
        }))
      ),
      lot
    );
  if (mode === 'round-trip') {
    const built = buildLayout(layoutOf(building), sidesOfSource(building), { mirror: false });
    return toModelSpace(meshOfPrisms(built.prisms), lot);
  }
  const output = mode.run({
    lot,
    homes: homesWanted(building, fold.library.floorPerHome),
    seed: fnv1a32(lotId),
    library: fold.library
  });
  if (!output) throw new CannotRun(`${mode.id} gave nothing for lot ${lotId}`);
  if (output.mesh) return output.mesh;
  const prisms: Prism[] = output.solids.map((solid, partIndex) => ({
    rings: [solid.ring],
    bottomM: solid.bottomM,
    topM: solid.topM,
    partIndex
  }));
  if (!prisms.length) throw new CannotRun(`${mode.id} gave no solids for lot ${lotId}`);
  return toModelSpace(meshOfPrisms(prisms), lot);
}
