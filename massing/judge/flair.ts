// Edge flair: street-face features, edge jogs and small roof parts, counted with the face finder.
import {
  faceProfiles,
  footprintOf,
  isEdgeJog,
  isFlair,
  isSmallRoofPart,
  isStrictBay,
  roofParts,
  streetDirections
} from '../geom/faces';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Massing } from '../geom/massing';
import { readJsonGz } from '../lib/gz';
import { BANDS, type BandIndex, type Lot, type Population } from '../population/types';
import { STRATEGIES } from '../strategies/registry';
import type { StrategyRun } from './run';
import { runFileName } from './run-files';

export interface BuildingFlair {
  streetSpanM: number;
  strict: number;
  loose: number;
  streetJogs: number;
  smallRoofParts: number;
}

/** One building's flair on its street faces; roof parts anywhere on the roof. */
export function flairOf(m: Massing, lot: Lot): BuildingFlair {
  const profiles = faceProfiles(footprintOf(m), streetDirections(lot)).filter((p) => p.street);
  const features = profiles.flatMap((p) => p.features);
  return {
    streetSpanM: profiles.reduce((sum, p) => sum + p.spanM, 0),
    strict: features.filter(isStrictBay).length,
    loose: features.filter(isFlair).length,
    streetJogs: features.filter(isEdgeJog).length,
    smallRoofParts: roofParts(m).filter(isSmallRoofPart).length
  };
}

/** Shares are 0 to 1; rates are pooled per 10 m of street face. */
export interface FlairRow {
  source: string;
  band: BandIndex;
  buildings: number;
  strictAny: number;
  strictPer10m: number;
  looseAny: number;
  loosePer10m: number;
  streetJogsPer10m: number;
  smallRoofAny: number;
}

export function flairRows(
  entries: readonly { source: string; band: BandIndex; flair: BuildingFlair }[]
): FlairRow[] {
  const groups = new Map<string, { source: string; band: BandIndex; flairs: BuildingFlair[] }>();
  for (const e of entries) {
    const key = `${e.band}\u0000${e.source}`;
    const group = groups.get(key) ?? { source: e.source, band: e.band, flairs: [] };
    group.flairs.push(e.flair);
    groups.set(key, group);
  }
  const rank = (source: string): number => (source === 'real' ? 0 : 1);
  return [...groups.values()]
    .sort(
      (a, b) =>
        a.band - b.band ||
        rank(a.source) - rank(b.source) ||
        (a.source < b.source ? -1 : a.source > b.source ? 1 : 0)
    )
    .map(({ source, band, flairs }) => {
      const n = flairs.length;
      const sum = (pick: (f: BuildingFlair) => number): number =>
        flairs.reduce((total, f) => total + pick(f), 0);
      const share = (pick: (f: BuildingFlair) => number): number =>
        flairs.filter((f) => pick(f) >= 1).length / n;
      const span = sum((f) => f.streetSpanM);
      const per10m = (pick: (f: BuildingFlair) => number): number =>
        span ? (sum(pick) / span) * 10 : 0;
      return {
        source,
        band,
        buildings: n,
        strictAny: share((f) => f.strict),
        strictPer10m: per10m((f) => f.strict),
        looseAny: share((f) => f.loose),
        loosePer10m: per10m((f) => f.loose),
        streetJogsPer10m: per10m((f) => f.streetJogs),
        smallRoofAny: share((f) => f.smallRoofParts)
      };
    });
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
const rate = (x: number): string => x.toFixed(2);

/** The findings table's columns. */
export function flairMarkdown(rows: readonly FlairRow[]): string {
  const lines = [
    '| band | source | buildings | strict any | strict /10 m | loose any | loose /10 m | street jogs /10 m | small roof part any |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  ];
  for (const r of rows) {
    lines.push(
      `| ${BANDS[r.band].id} | ${r.source} | ${r.buildings} | ${pct(r.strictAny)} | ${rate(r.strictPer10m)} | ` +
        `${pct(r.looseAny)} | ${rate(r.loosePer10m)} | ${rate(r.streetJogsPer10m)} | ${pct(r.smallRoofAny)} |`
    );
  }
  return lines.join('\n');
}

/**
 * The table for the population's real buildings and each strategy's run lots in `runsDir`.
 * A strategy with no run file is named and left out; one whose run holds fewer buildings than
 * it was asked for (a lot with no massing, or a lot outside the population) says how many.
 */
export function flairReport(
  pop: Population,
  runsDir: string,
  warn: (line: string) => void
): string {
  const byId = new Map(pop.buildings.map((b) => [b.id, b]));
  const entries: { source: string; band: BandIndex; flair: BuildingFlair }[] = pop.buildings.map(
    (b) => ({ source: 'real', band: b.band, flair: flairOf(b.massing, b.lot) })
  );
  for (const strategy of STRATEGIES) {
    const file = join(runsDir, runFileName(strategy));
    if (!existsSync(file)) {
      warn(`${strategy.id}: no run file`);
      continue;
    }
    const { run } = readJsonGz<{ run: StrategyRun }>(file);
    let skipped = 0;
    for (const lotRun of run.lots) {
      const building = byId.get(lotRun.lotId);
      if (!building || !lotRun.massing) {
        skipped++;
        continue;
      }
      entries.push({
        source: strategy.id,
        band: building.band,
        flair: flairOf(lotRun.massing, building.lot)
      });
    }
    if (skipped > 0) warn(`${strategy.id}: ${skipped} lots skipped (no massing)`);
  }
  return flairMarkdown(flairRows(entries));
}
