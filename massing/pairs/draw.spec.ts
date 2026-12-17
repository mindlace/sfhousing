import { describe, expect, it } from 'vitest';
import type { Massing } from '../geom/massing';
import { lotOf, rect, rowLot } from '../test/fixtures';
import type { Lot } from '../population/types';
import { pairView, silhouetteSvg } from './draw';

const lot: Lot = {
  ...lotOf(rowLot()),
  neighbours: {
    columns: [
      { rings: [rect(-8, 1, 0, 20)], topM: 15.5 },
      { rings: [rect(rowLot().outer[1][0], 0, rowLot().outer[1][0] + 6, 18)], topM: 9.3 }
    ]
  }
};
const width = rowLot().outer[1][0];

const low: Massing = { columns: [{ rings: [rect(0, 0, width, 12)], topM: 9.3 }] };
const tall: Massing = {
  columns: [
    { rings: [rect(0, 0, width, 6)], topM: 6.2 },
    { rings: [rect(0, 6, width, 20)], topM: 31 }
  ]
};

const viewBoxOf = (svg: string): number[] =>
  svg
    .match(/viewBox="([^"]+)"/)![1]
    .split(' ')
    .map(Number);
/** One element a line: the lines that are not the building's, in order. */
const sceneLines = (svg: string): string[] =>
  svg.split('\n').filter((line) => !line.includes('class="building'));
const buildingLines = (svg: string): string[] =>
  svg.split('\n').filter((line) => line.includes('class="building'));
const fillsOf = (lines: string[]): number[] =>
  lines.flatMap((line) => {
    const m = line.match(/fill="rgb\((\d+),(\d+),(\d+)\)"/);
    return m ? [Number(m[1])] : [];
  });

describe('the silhouettes', () => {
  it('draws both sides with the same lot, neighbours and view', () => {
    const view = pairView(lot, [low, tall]);
    const left = silhouetteSvg(low, lot, view);
    const right = silhouetteSvg(tall, lot, view);
    expect(viewBoxOf(left)).toEqual(viewBoxOf(right));
    // the neighbours may be drawn in another place among the building's faces, never otherwise
    expect([...sceneLines(left)].sort()).toEqual([...sceneLines(right)].sort());
    expect(sceneLines(left).filter((l) => l.includes('class="neighbour')).length).toBeGreaterThan(
      0
    );
    expect(buildingLines(left)).not.toEqual(buildingLines(right));
    expect(buildingLines(left).length).toBeGreaterThan(0);
  });

  it('fits the view to both buildings, so the taller one is not shrunk', () => {
    const together = pairView(lot, [low, tall]);
    const lowAlone = pairView(lot, [low]);
    expect(viewBoxOf(silhouetteSvg(low, lot, together))).toEqual(
      viewBoxOf(silhouetteSvg(tall, lot, together))
    );
    // the pair's view holds the tall building whole, so it is taller than the low one's own
    const [x, y, w, h] = viewBoxOf(silhouetteSvg(tall, lot, together));
    const [, , , heightAlone] = viewBoxOf(silhouetteSvg(low, lot, lowAlone));
    expect(h).toBeGreaterThan(heightAlone);
    const points = buildingLines(silhouetteSvg(tall, lot, together)).flatMap((line) =>
      (line.match(/points="([^"]+)"/)?.[1].split(' ') ?? []).map((p) => p.split(',').map(Number))
    );
    expect(points.length).toBeGreaterThan(0);
    for (const [px, py] of points) {
      expect(px).toBeGreaterThanOrEqual(x);
      expect(px).toBeLessThanOrEqual(x + w);
      expect(py).toBeGreaterThanOrEqual(y);
      expect(py).toBeLessThanOrEqual(y + h);
    }
    // alone, the low building's view leaves the tall one's top outside
    const [, ay, , ah] = viewBoxOf(silhouetteSvg(low, lot, lowAlone));
    expect(points.some(([, py]) => py < ay || py > ay + ah)).toBe(true);
  });

  it('draws the neighbours lighter than the building and the street beside the lot', () => {
    const svg = silhouetteSvg(tall, lot, pairView(lot, [tall]));
    const building = fillsOf(buildingLines(svg));
    const neighbours = fillsOf(svg.split('\n').filter((l) => l.includes('class="neighbour')));
    expect(Math.min(...neighbours)).toBeGreaterThan(Math.max(...building));
    expect(svg.split('\n').filter((l) => l.includes('class="street"'))).toHaveLength(1);
    expect(svg.split('\n').filter((l) => l.includes('class="lot"'))).toHaveLength(1);
  });

  it('draws a nearer column after a farther one', () => {
    // a low front bar and a tall back block: the front is nearer the street, and the viewer
    const svg = silhouetteSvg(tall, lot, pairView(lot, [tall]));
    const tops = buildingLines(svg).filter((l) => l.includes('class="building top"'));
    // each rectangle's top is two triangles
    expect(tops).toHaveLength(4);
    const meanY = (line: string): number => {
      const ys = line
        .match(/points="([^"]+)"/)![1]
        .split(' ')
        .map((p) => Number(p.split(',')[1]));
      return ys.reduce((s, y) => s + y, 0) / ys.length;
    };
    // the front bar's top (6.2 m, at the street) sits low in the picture, the back block's
    // (31 m) high; the back block's go first
    const order = tops.map(meanY);
    expect(Math.max(order[0], order[1])).toBeLessThan(Math.min(order[2], order[3]));
  });

  it('holds no text, id, title or story count', () => {
    const svg = silhouetteSvg(tall, lot, pairView(lot, [tall]));
    expect(svg).not.toMatch(/<text|<title|<desc|\sid=|<!--|stor/i);
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
  });

  it('draws the same massing on the same lot the same way every time', () => {
    const view = pairView(lot, [low, tall]);
    expect(silhouetteSvg(tall, lot, view)).toBe(silhouetteSvg(tall, lot, view));
  });
});
