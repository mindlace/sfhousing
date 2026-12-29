// A truss in one plane: two chords, a post at each panel point and a diagonal in each panel.
import type { BridgeBuilder, Point } from './parts';

export interface TrussSection {
  /** The chords: level across, and how deep each is. */
  chordAcrossM: number;
  topDeepM: number;
  bottomDeepM: number;
  /** Posts and diagonals: across the truss. */
  webAcrossM: number;
  /** A post along the truss, a diagonal in its plane. */
  postM: number;
  diagonalM: number;
}

export function truss(
  b: BridgeBuilder,
  o: {
    /** Panel points in order; `top`: its diagonals meet the top chord. */
    nodes: readonly { u: number; top: boolean }[];
    topAt(u: number): Point; // chord centres
    bottomAt(u: number): Point;
    section: TrussSection;
    /**
     * The u of the chords' points, in order and from the first node to the last, `topAt` and
     * `bottomAt` straight between them; without it, one at every node.
     */
    chordJoints?: readonly number[];
    /** Draws the top chord, through `tops`, in place of its one bar. */
    topChord?(tops: readonly Point[]): void;
  }
): void {
  const { chordAcrossM, topDeepM, bottomDeepM, webAcrossM, postM, diagonalM } = o.section;
  const tops = o.nodes.map((n) => o.topAt(n.u));
  const bottoms = o.nodes.map((n) => o.bottomAt(n.u));
  const [topLine, bottomLine] = o.chordJoints
    ? [o.chordJoints.map((u) => o.topAt(u)), o.chordJoints.map((u) => o.bottomAt(u))]
    : [tops, bottoms];
  if (o.topChord) o.topChord(topLine);
  else b.bar(topLine, chordAcrossM, topDeepM);
  b.bar(bottomLine, chordAcrossM, bottomDeepM);
  const [start, end] = [tops[0], tops[tops.length - 1]];
  // as a bar's `up`, the way the truss runs turns a post's `deepM` along it
  const along: Point = [end[0] - start[0], end[1] - start[1], end[2] - start[2]];
  o.nodes.forEach((_, i) => b.bar([bottoms[i], tops[i]], webAcrossM, postM, along));
  const meets = (i: number): Point => (o.nodes[i].top ? tops[i] : bottoms[i]);
  for (let i = 1; i < o.nodes.length; i++) b.bar([meets(i - 1), meets(i)], webAcrossM, diagonalM);
}
