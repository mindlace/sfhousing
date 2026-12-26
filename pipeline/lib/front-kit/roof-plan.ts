// Which roof a front ends in: a part of the kit over a flat roof, today's own shape run on over the
// front metre where it pitches already, or nothing but the edge.
import { FRONT_KIT } from '../../front-kit-config.js';
import type { FrontRecord } from '../fronts/record.js';
import type { FrontSite, TodaysRoof } from './frame.js';
import { clamp, EPS, lengthOf, middleOf, usableOf, type Span } from './levels.js';
import type { KitSolid } from './parts.js';
import {
  dormer,
  gable,
  hip,
  leanTo,
  shapedParapet,
  sideGable,
  tileStrip,
  type RoofPlace
} from './roofs.js';

const { roof: SIZES } = FRONT_KIT;
/** How closely the roof behind a front is looked at, along the front and into the house. */
const ALONG = [0.1, 0.3, 0.5, 0.7, 0.9];
const STEP_M = 0.5;

const todaysRoof = (s: FrontSite): TodaysRoof =>
  s.roof ?? {
    heightAt: (_, backM) => (backM <= s.depthM ? s.roofM : null),
    endsAt: (backM) => (backM <= s.depthM ? [0, s.widthM] : null)
  };
/**
 * The roof at places along the front, `backM` behind it; null where there is none at one of them.
 */
function heightsAt(s: FrontSite, backM: number): number[] | null {
  const heights = ALONG.flatMap((share) => todaysRoof(s).heightAt(share * s.widthM, backM) ?? []);
  return heights.length === ALONG.length ? heights : null;
}

/** Today's roof is about as high as its edge as far back as this. */
export function isLevelTo(s: FrontSite, backM: number): boolean {
  for (let back = STEP_M / 2; back < backM; back += STEP_M) {
    const heights = heightsAt(s, back);
    if (!heights?.every((z) => Math.abs(z - s.roofM) <= SIZES.levelM)) return false;
  }
  return true;
}

/** Today's roof behind the cut, as far as a front cares. */
type Today =
  | { form: 'gable'; eaveM: number; riseM: number }
  /** It rises from the street. */
  | { form: 'slope'; atCutM: number }
  | { form: 'level' };

function todayOf(s: FrontSite, cutM: number): Today {
  const near = heightsAt(s, cutM + 0.1);
  if (!near) return { form: 'level' };
  const [end0, , middle, , end1] = near;
  // a gable rises in a straight line from the eaves at both ends to the middle
  const riseM = (middle - (end0 + end1) / 2) / (0.5 - ALONG[0]) / 2;
  const eaveM = (end0 + end1) / 2 - 2 * ALONG[0] * riseM;
  const isStraight = near.every(
    (z, k) => Math.abs(z - eaveM - riseM * (1 - 2 * Math.abs(ALONG[k] - 0.5))) <= SIZES.levelM
  );
  if (riseM >= SIZES.pitchedM && isStraight) return { form: 'gable', eaveM, riseM };
  const far = heightsAt(s, cutM + 1.1);
  const isLevelAlong = Math.max(...near) - Math.min(...near) <= SIZES.levelM;
  const atCutM = near.reduce((sum, z) => sum + z, 0) / near.length;
  const isRising = far?.every((z, k) => z - near[k] >= SIZES.leanM[0]) ?? false;
  const leanM = atCutM - s.roofM;
  if (isLevelAlong && isRising && leanM >= SIZES.leanM[0] && leanM <= SIZES.leanM[1])
    return { form: 'slope', atCutM };
  return { form: 'level' };
}

/** The roof of a front by its record; what has no ornament has no cornice either. */
function wishedRoof(r: FrontRecord): FrontRecord['roof'] {
  if (r.type === 'CR' && r.roof !== 'plain') return 'slope';
  if (r.roof === 'cornice' && (r.type === 'PB' || r.type === 'MB')) return 'plain';
  return r.roof;
}
export const hasCorniceEdge = (r: FrontRecord): boolean => wishedRoof(r) === 'cornice';

export interface RoofPlan {
  /** The top of the front's wall. */
  topM: number;
  /**
   * What stands on it.
   *
   * @param p.span the part of the front under it
   * @param p.wallV the main wall
   * @param p.outM how far what reaches the roof edge stands out from that
   */
  parts(p: {
    span: Span;
    wallV: number;
    outM: number;
    tone: number;
    hasOrnament: boolean;
  }): KitSolid[];
}

/** @param cutM how far back from the front line the body is cut */
export function roofPlan(r: FrontRecord, s: FrontSite, cutM: number): RoofPlan {
  const wished = wishedRoof(r);
  const none: RoofPlan = { topM: s.roofM, parts: () => [] };
  if (wished === 'plain' || wished === 'cornice') return none;
  const today = todayOf(s, cutM);
  const isPitched = wished === 'gable' || wished === 'hip' || wished === 'slope';
  const usable = usableOf(s);
  /** A front plane over what stands forward, but not before a neighbour's building. */
  const frontOf = ({ wallV, outM }: { wallV: number; outM: number }): number =>
    wallV + SIZES.outM + (lengthOf(usable) < s.widthM - EPS ? 0 : Math.max(0, outM - 0.05));
  /** Just into the body, behind the cut. */
  const behindCutM = cutM + FRONT_KIT.wall.inBodyM;

  if (today.form === 'gable' && isPitched) {
    // its eave a decimetre over today's, so that the two slopes are not one within a rounding
    const topM = today.eaveM + 0.1 - SIZES.eaveM;
    return {
      topM,
      parts: ({ span, tone, ...at }) => [
        gable({
          from: span[0],
          to: span[1],
          frontV: frontOf(at),
          backV: -cutM - 0.1,
          topM,
          riseM: today.riseM,
          tone,
          windowM: FRONT_KIT.FCB.wallWindowM
        })
      ]
    };
  }
  /** How far back a part may go: as wide as the body, on a roof no lower than its edge. */
  const roomFor = (span: Span, mostM: number): { span: Span; backM: number } => {
    let kept = { span, backM: 0 };
    for (let back = STEP_M; back <= mostM + EPS; back += STEP_M) {
      const ends = todaysRoof(s).endsAt(back);
      const isLower = heightsAt(s, back)?.some((z) => z < s.roofM - SIZES.levelM) ?? true;
      if (!ends || isLower) break;
      const next: Span = [Math.max(kept.span[0], ends[0]), Math.min(kept.span[1], ends[1])];
      // over the front metre the front's own wall is under it, from end to end
      if (back <= cutM) continue;
      if (next[0] - span[0] > SIZES.insetM || span[1] - next[1] > SIZES.insetM) break;
      kept = { span: next, backM: back };
    }
    return kept.backM < behindCutM ? { span, backM: behindCutM } : kept;
  };
  /** The highest of today's roof over a depth, at its middle. */
  const ridgeOf = (backM: number): number => {
    let high = -Infinity;
    for (let back = cutM; back <= backM; back += STEP_M)
      high = Math.max(high, todaysRoof(s).heightAt(s.widthM / 2, back) ?? -Infinity);
    return high;
  };
  const at = (span: Span, frontV: number, tone: number): Omit<RoofPlace, 'backV' | 'riseM'> => ({
    from: span[0],
    to: span[1],
    frontV,
    topM: s.roofM,
    tone
  });
  const lean: RoofPlan['parts'] = ({ span, tone, hasOrnament, ...p }) => {
    if (today.form !== 'slope') return [];
    const slope = leanTo({
      ...at(span, frontOf(p), tone),
      backV: -cutM - 0.1,
      riseM: today.atCutM - s.roofM
    });
    return [slope, ...(r.type === 'CR' && hasOrnament ? dormerOnToday(span, tone) : [])];
  };
  const dormerSpan = (span: Span): Span | null => {
    const { widthM, leastFrontM } = FRONT_KIT.CR.dormer;
    const middle = middleOf(span);
    return lengthOf(span) < leastFrontM ? null : [middle - widthM / 2, middle + widthM / 2];
  };
  const dormerOnToday = (span: Span, tone: number): KitSolid[] => {
    const { wallM, riseM } = FRONT_KIT.CR.dormer;
    const own = dormerSpan(span);
    const frontM = cutM + 0.3;
    const heightAt = (backM: number): number =>
      todaysRoof(s).heightAt(s.widthM / 2, backM) ?? -Infinity;
    const topM = heightAt(frontM);
    for (let back = frontM + STEP_M; own && back <= SIZES.backM; back += STEP_M)
      if (heightAt(back) >= topM + SIZES.eaveM + wallM + riseM)
        return [dormer({ ...at(own, -frontM, tone), topM, backV: -back })];
    return [];
  };
  if (s.corner) return { topM: s.roofM, parts: isPitched || wished === 'tile' ? lean : none.parts };

  const parts: RoofPlan['parts'] = (p) => {
    const { span, tone, wallV } = p;
    const frontV = frontOf(p);
    if (wished === 'shaped') return p.hasOrnament ? [shapedParapet(at(span, wallV, tone))] : [];
    if (wished === 'gable') {
      const [least, most] = SIZES.riseM;
      const riseM = clamp(gableShare(r) * lengthOf(span), least, most);
      if (ridgeOf(SIZES.backM) >= s.roofM + SIZES.eaveM + riseM - SIZES.nearRidgeM) return lean(p);
      const room = roomFor(span, SIZES.backM);
      return [
        gable({
          ...at(room.span, frontV, tone),
          backV: -room.backM,
          riseM,
          windowM: FRONT_KIT.FCB.wallWindowM
        })
      ];
    }
    if (today.form === 'slope') return lean(p);
    if (wished === 'tile') return [tileStrip(at(span, frontV, tone))];
    if (wished === 'hip') {
      const room = roomFor(span, SIZES.hip.backM);
      if (ridgeOf(room.backM) >= s.roofM + SIZES.hip.riseM - SIZES.nearRidgeM) return [];
      return [hip({ ...at(room.span, frontV, tone), backV: -room.backM, riseM: SIZES.hip.riseM })];
    }
    const size = r.type === 'CR' ? FRONT_KIT.CR.slope : SIZES.slope;
    const room = roomFor(span, size.backM);
    if (ridgeOf(room.backM) >= s.roofM + size.riseM - SIZES.nearRidgeM) return [];
    // where there is less room, a smaller one of the same pitch
    const share = Math.min(1, room.backM / size.backM);
    const ridgeV = -share * size.ridgeM;
    const riseM = share * size.riseM;
    const slope = sideGable({
      ...at(room.span, frontV, tone),
      ridgeV,
      backV: -room.backM,
      riseM
    });
    const own = r.type === 'CR' && p.hasOrnament && share === 1 ? dormerSpan(room.span) : null;
    if (!own) return [slope];
    const { backM, wallM, riseM: dormerRiseM } = FRONT_KIT.CR.dormer;
    const climb = riseM / (frontV - ridgeV);
    const topM = s.roofM + SIZES.eaveM + climb * (frontV + backM);
    const deepM = (SIZES.eaveM + wallM + dormerRiseM) / climb;
    const backV = Math.max(-backM - deepM, ridgeV);
    return [slope, dormer({ ...at(own, -backM, tone), topM, backV })];
  };
  return { topM: s.roofM, parts };
}

const gableShare = (r: FrontRecord): number => {
  const shares: Record<string, number> = FRONT_KIT.gableRise;
  return shares[r.type] ?? shares.other;
};
