// GPU tests of the Bay Bridge's western span from afar; what is asked of it is in test/steady.ts.
import { STRUCTURE_MODELS } from '../structures';
import { bayBridgeWest } from './bay-bridge-west';
import { cableLine } from './bay-bridge-west-spans';
import { steadinessTests } from './test/steady';

steadinessTests({
  row: STRUCTURE_MODELS.find((m) => m.structure === 'bay-bridge-west')!,
  mesh: bayBridgeWest(),
  cables: [
    { name: 'north-west cable', line: cableLine(1) },
    { name: 'south-east cable', line: cableLine(-1) }
  ],
  // the tower W3, with two spans in sight
  middle: { x: -380, z: 70 },
  slantBearing: 345,
  squareBearing: 310
});
