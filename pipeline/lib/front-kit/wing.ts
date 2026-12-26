// OG's low wing at the entry: the room over it, set back behind the wing's own front.
import { FRONT_KIND } from '../../../src/lib/data/front-faces.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import type { Span } from './levels.js';
import { wallLook, windowRow, type KitSolid } from './parts.js';
import type { Plot } from './plot.js';
import { lookOf, prism } from './solid.js';

export interface Wing {
  /** It stands at the left, up to here. */
  toM: number;
  topM: number;
  /** Its front. */
  wallV: number;
}

/**
 * The room over a low wing, cut from the body: the upper part's side and a wall behind it, a window
 * in it.
 */
export function overWing(p: Plot, wing: Wing, setbackM: number): KitSolid {
  const span: Span = [-FRONT_KIT.sunkM, wing.toM];
  const { from, to } = p.at(span);
  const [back, front] = [-setbackM - FRONT_KIT.OG.wing.deepM, 0];
  const row = windowRow(wing.toM, FRONT_KIT.OG.backWindowM, { onBay: true });
  const behind = wallLook(FRONT_KIND.wall, p.floorsFrom(0), p.tone, { row });
  const side = lookOf({ tone: p.tone });
  return prism(
    [
      { at: [from, back], look: side },
      { at: [from, front], look: side },
      { at: [to, front], look: side },
      { at: [to, back], look: behind }
    ],
    wing.topM,
    p.levels.roofM + FRONT_KIT.join.edgeReachM,
    { bottom: lookOf({ kind: FRONT_KIND.roof }) }
  );
}
