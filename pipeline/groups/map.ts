// The map group: what is only drawn. The render boxes, the building and mesh tiles, the ground
// files, the bridge decks, the basemap and the fonts, from the shared tables and the locked
// artifacts.
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BBOX, MAP_PROFILE, MAP_SQL_VARS } from '../config/map';
import { BuildError } from '../lib/build-error';
import { decksFileOf, decksMeasuredFileOf, decksUnseenFileOf } from '../lib/decks/artifact';
import { openDuck } from '../lib/duck';
import { frontsRecordCounts, frontsReportCounts } from '../lib/fronts/artifact';
import { groundFarFileOf, groundFileOf } from '../lib/ground/artifact';
import { gridBounds } from '../lib/ground/terrain';
import { boxesFilesOf } from '../lib/lidar/artifact';
import { rawPath } from '../lib/lock';
import { Report } from '../lib/report';
import { solidsFilesOf } from '../lib/solids/artifact';
import { ROADS_ID, readRoadSegments } from '../sources/overture-roads';
import { writeDeckFiles } from '../steps/deck-files';
import { readGroundBin, writeGroundFiles } from '../steps/ground-files';
import { writeMeshTiles, type MeshTilesResult, type NearTilesKept } from '../steps/mesh-tiles';
import { writeRenderBoxes } from '../steps/render-boxes';
import {
  BUILDINGS_INPUT,
  installFonts,
  materialiseFonts,
  parcelIdsAtZoom,
  writeBasemap,
  writeBuildingsTiles
} from '../steps/tiles';
import { MAP } from './declare/map';
import type { GroupInput, MapPart, SharedPart } from './part';
import { takeOver } from './tables';

export interface MapInput extends GroupInput {
  /** Where the near mesh tiles are kept; without it every one is made. */
  near?: NearTilesKept;
}

export async function runMap(i: MapInput, shared: SharedPart): Promise<MapPart> {
  const { lock, rawDir, byName, outDir } = i;
  const live = i.mode === 'live';
  // The basemap archive's raw path: the build copies it to basemap.pmtiles.
  const basemap = lock.sources.find((s) => s.id === 'protomaps-basemap')?.files[0];
  if (!basemap) throw new BuildError('lock has no protomaps-basemap file');
  const solidsFiles = solidsFilesOf(lock, rawDir, byName);
  const groundFile = groundFileOf(lock, rawDir, byName);
  const report = new Report();
  const warnings = [...shared.warnings];
  for (const dir of [outDir, i.workingDir, i.scratch]) mkdirSync(dir, { recursive: true });
  const db = await openDuck({ vars: MAP_SQL_VARS });
  try {
    await takeOver(db, i.tablesFile, MAP.tables);
    // The render-only boxes (docs/dev/pipeline.md, Building boxes in build): beside pieces, which
    // they never touch. Without a building-boxes entry nothing is created (`written` false) and
    // the tiles carry today's single boxes.
    const renderBoxes = await report.time('render-boxes', () =>
      writeRenderBoxes({
        db,
        files: boxesFilesOf(lock, rawDir, byName),
        derivedDir: i.workingDir
      })
    );
    const counts: Record<string, number> = { ...shared.counts, ...renderBoxes.counts };
    let meshTiles: MeshTilesResult = { written: false, counts: {}, warnings: [] };
    if (!i.skipTiles) {
      // With the building-boxes artifact, z14+ carry the render boxes (docs/dev/building-boxes.md);
      // without it the archive holds the single boxes and the report has no drop count. The
      // solids' towers are drawn at z12 and z13 too, so their old boxes on no lot are left out
      // there.
      const tiles = await report.time('tiles', () =>
        writeBuildingsTiles(db, outDir, i.scratch, {
          split: renderBoxes.written,
          solidPieces: solidsFiles?.pieces
        })
      );
      const archive = join(outDir, 'buildings.pmtiles');
      if (renderBoxes.written) {
        counts['tiles.buildings.drops_z14plus'] = tiles.dropsAtSplit;
        counts['tiles.buildings.z12_parcels'] = await parcelIdsAtZoom(archive, 12, BBOX);
        counts['tiles.buildings.z13_parcels'] = await parcelIdsAtZoom(archive, 13, BBOX);
      }
      // tippecanoe's bytes vary by platform: live builds only, so the fixture report stays stable.
      if (live) counts['tiles.buildings.bytes'] = statSync(archive).size;
      // The prebuilt mesh tiles z14 and z15 draw from (docs/dev/pipeline.md); checked against
      // render_pieces first. Without the building-solids artifact nothing is written.
      meshTiles = await report.time('mesh-tiles', () =>
        writeMeshTiles({
          db,
          files: solidsFiles,
          groundFile,
          outDir,
          buildingsInput: join(i.scratch, BUILDINGS_INPUT),
          profile: MAP_PROFILE[i.mode],
          fixture: !live,
          near: i.near
        })
      );
      if (meshTiles.nearMs !== undefined) report.timings['mesh-tiles.near'] = meshTiles.nearMs;
      if (solidsFiles) Object.assign(meshTiles.counts, frontsRecordCounts(lock));
      if (live && 'solids.fronts' in meshTiles.counts)
        Object.assign(meshTiles.counts, frontsReportCounts(lock, rawDir, byName));
    } else if (solidsFiles) {
      // the invariant reads this: the tiles were skipped, the artifact is there
      meshTiles = { written: false, counts: { 'mesh_tiles.skipped': 1 }, warnings: [] };
    }
    warnings.push(...meshTiles.warnings);
    // The locked ground and the elevation tiles drawn from it, checked by V44. Without the
    // ground-surface artifact, or without tiles, neither file nor manifest key is written.
    const ground = i.skipTiles
      ? { written: false, counts: groundFile ? { 'ground.skipped': 1 } : {}, warnings: [] }
      : await report.time('ground', () =>
          writeGroundFiles({
            db,
            groundFile,
            farFile: groundFarFileOf(lock, rawDir, byName),
            outDir,
            boxes: renderBoxes.written,
            live
          })
        );
    warnings.push(...ground.warnings);
    // The locked decks, landed on that ground and held by V46 to the basemap's bridges. Without the
    // bridge-decks or the ground-surface artifact, or without tiles, neither file nor manifest key
    // is written.
    const basemapFile = rawPath(rawDir, basemap, byName);
    const decksFile = decksFileOf(lock, rawDir, byName);
    const decks = i.skipTiles
      ? {
          written: false,
          counts: decksFile ? { 'decks.skipped': 1 } : {},
          warnings: [],
          lists: null
        }
      : await report.time('decks', async () => {
          const roads = lock.sources.find((s) => s.id === ROADS_ID)?.files[0];
          return writeDeckFiles({
            decksFile,
            measuredFile: decksMeasuredFileOf(lock, rawDir, byName),
            unseenFile: decksUnseenFileOf(lock, rawDir, byName),
            basemapFile,
            roads: roads ? await readRoadSegments(rawPath(rawDir, roads, byName), db) : [],
            groundFile,
            outDir,
            live
          });
        });
    warnings.push(...decks.warnings);
    // The locked protomaps extract, copied byte for byte.
    writeBasemap(basemapFile, outDir);
    const fonts = join(i.scratch, 'fonts');
    await materialiseFonts(lock, rawDir, byName, fonts);
    installFonts(fonts, outDir);
    const overtureContrib = await db.all<{ dataset: string; n: number }>(
      'SELECT dataset, n FROM overture_contrib ORDER BY dataset'
    );
    Object.assign(counts, meshTiles.counts, ground.counts, decks.counts);
    for (const o of overtureContrib) counts[`overture.contrib.${o.dataset}`] = o.n;
    return {
      counts,
      warnings,
      sharedWarnings: shared.warnings.length,
      timings: report.timings,
      overtureContrib,
      wrote: { meshTiles: meshTiles.written, ground: ground.written },
      ...(decks.lists && groundFile
        ? { decks: { bounds: gridBounds(await readGroundBin(groundFile)), lists: decks.lists } }
        : {})
    };
  } finally {
    db.close();
  }
}
