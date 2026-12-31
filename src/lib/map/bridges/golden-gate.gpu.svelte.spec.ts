// GPU tests of the Golden Gate from afar; what is asked of it is in test/steady.ts.
import { expect, it } from 'vitest';
import { STRUCTURE_MODELS } from '../structures';
import { breaksPct, MOVES, shimmerPct } from '../test/steadiness';
import { goldenGate } from './golden-gate';
import { cableLine } from './golden-gate-spans';
import type { BridgeMesh } from './parts';
import {
  compared,
  emptyMap,
  framesOf,
  lacking,
  LIMITS,
  look,
  standing,
  steadinessTests,
  WIDTH,
  type SteadyBridge
} from './test/steady';
import { onlyParts } from './test/surface';

const BRIDGE: SteadyBridge = {
  row: STRUCTURE_MODELS.find((m) => m.structure === 'golden-gate-bridge')!,
  mesh: goldenGate(),
  cables: [
    { name: 'west cable', line: cableLine(1) },
    { name: 'east cable', line: cableLine(-1) }
  ],
  middle: { x: -400, z: 60 },
  slantBearing: 300,
  squareBearing: 265
};

steadinessTests(BRIDGE);

it('at true thickness the measure fails', async () => {
  const at = await look(BRIDGE, BRIDGE.slantBearing, 13);
  const asThin = (mesh: BridgeMesh): BridgeMesh => {
    const leastPx = mesh.thin.leastPx.slice();
    for (const { kind, from, count } of mesh.parts)
      if (kind === 'cable')
        for (const v of mesh.indices.subarray(from, from + count)) leastPx[v] = 0;
    return { ...mesh, thin: { ...mesh.thin, leastPx } };
  };
  const [{ frame, lines }] = await emptyMap(at, [MOVES[0]]);
  const alone = asThin(onlyParts(BRIDGE.mesh, [BRIDGE.cables[0].name]));
  const [bare] = await standing(at, alone, () => framesOf(at, [MOVES[0]]));
  expect(breaksPct({ with: bare, without: frame }, lines[0], WIDTH)).toBeGreaterThan(0);
  const whole = await standing(at, asThin(BRIDGE.mesh), () => framesOf(at));
  const frames = await compared(at, whole, lacking(BRIDGE.mesh, 'cable'));
  expect(shimmerPct(frames, WIDTH)).toBeGreaterThan(LIMITS.cable);
});
