import { isBuilt } from './cut';
import type { PartCut } from './types';

/**
 * A building as a short recipe of parts by level, in the manner of Proc-GS (arXiv 2412.07660):
 * each run of stories with the parts on it, lowest first, like parts counted (`street-bar×2`),
 * levels apart by ` | `, open ground last (`ground: court, rear-yard`).
 */
export function recipeOf(cut: PartCut): string {
  const levels = new Map<string, { from: number; to: number; kinds: Map<string, number> }>();
  const ground = new Map<string, number>();
  const count = (into: Map<string, number>, kind: string) =>
    into.set(kind, (into.get(kind) ?? 0) + 1);
  for (const p of cut.parts) {
    if (!isBuilt(p)) {
      count(ground, p.kind);
      continue;
    }
    const key = `${p.fromStory}-${p.toStory}`;
    if (!levels.has(key)) levels.set(key, { from: p.fromStory, to: p.toStory, kinds: new Map() });
    count(levels.get(key)!.kinds, p.kind);
  }
  const words = (kinds: Map<string, number>): string =>
    [...kinds].map(([kind, n]) => (n > 1 ? `${kind}×${n}` : kind)).join(', ');
  const built = [...levels.values()]
    .sort((a, b) => a.from - b.from || b.to - a.to)
    .map((l) => `${l.from === l.to ? `L${l.from}` : `L${l.from}-${l.to}`}: ${words(l.kinds)}`);
  const lines = built.length ? built : ['nothing built'];
  if (ground.size) lines.push(`ground: ${words(ground)}`);
  return lines.join(' | ');
}
