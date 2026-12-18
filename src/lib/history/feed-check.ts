/**
 * Checks on the map's input itself (docs/dev/history-page.md, "The map's input"), read by the
 * specs on random files and by the build on the real one. Not shipped.
 */
import { normaliseRing } from '$lib/map/pack';
import { LOT_LOOK, type LotLooks } from '$lib/map/types';
import type { HistoryFeed } from './feed';
import { ringOf, type HistoryFile } from './file';
import type { HistoryPlan } from './lots';

const SITE = new Set<number>([LOT_LOOK.slab, LOT_LOOK.stalledFloors]);

/** A look record's ring, as the feed wrote it. */
function ringAt(l: LotLooks, i: number): string {
  const out: number[] = [];
  for (let v = l.startIndices[i]; v < l.startIndices[i + 1]; v++)
    out.push(l.positions[2 * v], l.positions[2 * v + 1]);
  return out.join(',');
}

/** What a stalled building's site is drawn on: its shape's rings, else its lots'. */
function ringsOf(f: HistoryFile, id: string, lots: string[]): string[] {
  const shape = f.shapes.buildings[id];
  const anchor = f.shapes.lots[lots[0]].anchor;
  const rings =
    shape && shape.parts.length > 0
      ? shape.parts.map((p) => ringOf(p.ring, anchor))
      : lots
          .filter((lot) => f.shapes.lots[lot])
          .map((lot) => ringOf(f.shapes.lots[lot].ring, f.shapes.lots[lot].anchor));
  return rings.map((r) => normaliseRing(r).flat().join(','));
}

/**
 * Every stalled building the plan draws has its own records, once (ruling R92): on each of its
 * stall's days (a flat one's only those it is drawn), one site record per ring of its shape and
 * one mark, on its first lot; and no record is drawn twice on any day. The faults, named; none:
 * [].
 */
export function stalledDrawnOnce(f: HistoryFile, plan: HistoryPlan, feed: HistoryFeed): string[] {
  const l = feed.looks;
  const keyOf = (
    what: string,
    lot: string,
    project: string,
    from: number,
    to: number,
    ring: string
  ) => [what, lot, project, Math.fround(from), Math.fround(to), ring].join('|');
  const want = new Map<string, string[]>();
  for (const b of plan.buildings) {
    if (b.shared || b.lots.length === 0 || !f.shapes.lots[b.lots[0]]) continue;
    const rings = ringsOf(f, b.id, b.lots);
    for (const s of b.stalled) {
      const days: [number, number][] = b.flat
        ? b.drawnSpans
            .map(([a, z]): [number, number] => [Math.max(a, s.from), Math.min(z, s.to)])
            .filter(([a, z]) => z > a)
        : [[s.from, s.to]];
      for (const [from, to] of days) {
        if (!(Math.fround(to) > Math.fround(from))) continue;
        const add = (key: string) => want.set(key, [...(want.get(key) ?? []), b.id]);
        for (const ring of rings) add(keyOf('site', b.lots[0], b.project, from, to, ring));
        add(keyOf('mark', b.lots[0], b.project, from, to, rings[0]));
      }
    }
  }
  const got = new Map<string, number>();
  const rows: { key: string; from: number; to: number }[] = [];
  for (let i = 0; i < l.kind.length; i++) {
    const mark = l.kind[i] === LOT_LOOK.mark && SITE.has(l.markOf[i]);
    if (!SITE.has(l.kind[i]) && !mark) continue;
    const key = keyOf(
      mark ? 'mark' : 'site',
      l.parcelId[i],
      l.projectId[i],
      l.from[i],
      l.to[i],
      ringAt(l, i)
    );
    got.set(key, (got.get(key) ?? 0) + 1);
    rows.push({ key, from: l.from[i], to: l.to[i] });
  }
  const faults: string[] = [];
  for (const [key, ids] of want) {
    const n = got.get(key) ?? 0;
    if (n < ids.length)
      faults.push(
        `${ids.join(', ')}: ${ids.length - n} of ${ids.length} not drawn (${key.slice(0, 80)})`
      );
  }
  for (const [key, n] of got) {
    const ids = want.get(key) ?? [];
    if (n > ids.length)
      faults.push(
        `${n - ids.length} record(s) drawn more than once or for no stall (${key.slice(0, 80)})`
      );
  }
  // On every day a record starts, no other record of the same kind, lot, project and ring shows.
  const bySite = new Map<string, { from: number; to: number }[]>();
  for (const r of rows) {
    const site = r.key
      .split('|')
      .filter((_, k) => k !== 3 && k !== 4)
      .join('|');
    bySite.set(site, [...(bySite.get(site) ?? []), r]);
  }
  for (const [site, list] of bySite)
    for (const r of list) {
      const on = list.filter((o) => o.from <= r.from && r.from < o.to).length;
      if (on > 1) {
        faults.push(`${on} records at once on day ${r.from} (${site.slice(0, 80)})`);
        break;
      }
    }
  return faults;
}
