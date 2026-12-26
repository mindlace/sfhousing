// What the map knows of a house's street front: one small record a building.

/** The front types of `pipeline/fronts/guide.md`, and CR, the Craftsman house. */
export type FrontType =
  'GB' | 'CT' | 'FC' | 'FCB' | 'SH' | 'DH' | 'MR' | 'SS' | 'OG' | 'PB' | 'MB' | 'AP' | 'CO' | 'CR';

export interface FrontRecord {
  bid: string;
  /** The lot whose reading or data the record rests on. */
  lot: string;
  source: 'read' | 'guessed';
  type: FrontType;
  floors: number;
  roof: 'gable' | 'hip' | 'slope' | 'tile' | 'shaped' | 'cornice' | 'plain';
  bay: 'angled' | 'square' | 'round' | 'full' | 'none';
  bays: number;
  doorSide: 'left' | 'right' | 'centre';
  doorLevel: 'ground' | 'upper';
  entry: 'porch' | 'recessed' | 'tunnel' | 'flush';
  stair: 'straight' | 'side' | 'inside' | 'none';
  garage: 'none' | 'single' | 'double' | 'more';
  shop: boolean;
  overhang: boolean;
  tone: 'light' | 'mid' | 'dark';
}
