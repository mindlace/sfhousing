import type { LabelledLot } from '../sides/types';
import { lotDepthM } from './sides-ref';
import type { Layout, LayoutPart, OutlinePolygon, PartStep, RepeatCopy } from './types';

/**
 * A layout seated on a lot before it is built or fitted. Depths are kept in metres by the builder,
 * so a layout read on a deep lot and built on a shallow one is clipped at the back: seating scales
 * every depth (the in-coordinates of outlines and steps, bands' `inM` and `depthM`, a base's
 * set-backs, a plate's and a court's centre `inM` and `depthM`, the rear yard) by the target
 * lot's depth over the source lot's (`lotDepthM`), never above 1. Along needs nothing: the builder
 * already scales a part's along shares with its side. Story counts never change. A lot as deep
 * as the source or deeper, or a layout with no source numbers, gives the layout itself.
 */
export function seatLayout(layout: Layout, lot: LabelledLot): Layout {
  const sourceM = layout.source?.depthM;
  if (!sourceM || !(sourceM > 0)) return layout;
  const scale = lotDepthM(lot) / sourceM;
  if (!(scale < 1)) return layout;
  const inOf = (inM: number): number => inM * scale;
  const outline = (polygons: OutlinePolygon[]): OutlinePolygon[] =>
    polygons.map((polygon) =>
      polygon.map((ring) => ring.map((p) => ({ alongShare: p.alongShare, inM: inOf(p.inM) })))
    );
  const steps = (list: PartStep[]): PartStep[] =>
    list.map((step) => ({ stories: step.stories, outline: outline(step.outline) }));
  const shaped = <T extends { outline?: OutlinePolygon[]; steps?: PartStep[] }>(part: T): T => ({
    ...part,
    ...(part.outline ? { outline: outline(part.outline) } : {}),
    ...(part.steps ? { steps: steps(part.steps) } : {})
  });
  const copy = (c: RepeatCopy): RepeatCopy => ({
    ...shaped(c),
    inM: inOf(c.inM),
    depthM: inOf(c.depthM)
  });
  const part = (p: LayoutPart): LayoutPart => {
    if (p.kind === 'base') {
      const backFrom: typeof p.backFrom = {};
      for (const [label, depthM] of Object.entries(p.backFrom) as [
        keyof typeof p.backFrom,
        number
      ][])
        backFrom[label] = inOf(depthM);
      return { ...shaped(p), backFrom };
    }
    if (!('fromShare' in p)) {
      return {
        ...shaped(p),
        depthM: inOf(p.depthM),
        centre: { alongShare: p.centre.alongShare, inM: inOf(p.centre.inM) }
      };
    }
    return {
      ...shaped(p),
      inM: inOf(p.inM),
      depthM: inOf(p.depthM),
      repeat: p.repeat
        ? { ...p.repeat, ...(p.repeat.copies ? { copies: p.repeat.copies.map(copy) } : {}) }
        : null
    };
  };
  return {
    ...layout,
    parts: layout.parts.map(part),
    open: {
      rearYardM: layout.open.rearYardM === null ? null : inOf(layout.open.rearYardM),
      courts: layout.open.courts.map((c) => ({
        ...c,
        centre: { alongShare: c.centre.alongShare, inM: inOf(c.centre.inM) },
        depthM: inOf(c.depthM)
      }))
    }
  };
}
