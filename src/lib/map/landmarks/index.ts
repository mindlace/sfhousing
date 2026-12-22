// The hand-built landmarks: each is drawn in place of its lot's measured blocks, once a tile has
// carried the lot (a dataset without the lot shows no landmark). See docs/dev/mesh-lots.md.
import type { LotControl, ModelMesh, ModelPlacement } from '../mesh/lot-control';
import { sutroModel } from './sutro';

export interface Landmark {
  name: string;
  /** The lot whose blocks the model replaces: the model must hold everything standing on it. */
  parcelId: string;
  model: () => ModelMesh;
  placement: ModelPlacement & { anchor: [lng: number, lat: number] };
}

export const LANDMARKS: readonly Landmark[] = [
  {
    name: 'Sutro Tower',
    parcelId: '2724003',
    model: sutroModel,
    placement: { anchor: [-122.4528284, 37.7552355] }
  }
];

export function placeLandmarks(control: LotControl): void {
  for (const { parcelId, model, placement } of LANDMARKS) {
    control.city.assignModel(parcelId, control.registerModel(model()), {
      ...placement,
      whenSeen: true
    });
  }
}
