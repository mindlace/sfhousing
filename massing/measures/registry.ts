/** Which part of the picture a measure reads, and what damaging it does. */
export type MeasureKind = 'lot' | 'part' | 'in-place' | 'outline';
export type DamageKind = 'court' | 'roof' | 'street' | 'face' | 'roof-part' | 'symmetry';

export const LOT_MEASURE_IDS = [
  'coverage',
  'floorAreaRatio',
  'topStories',
  'meanStories',
  'roofLevels',
  'wallPerArea',
  'stepPerArea',
  'hullFill',
  'enclosedCourt',
  'upperShare',
  'crownShare',
  'builtNearStreet',
  'builtMiddle',
  'builtDeep',
  'builtRear',
  'logLotArea',
  'logHomes'
] as const;
export const PART_MEASURE_IDS = [
  'streetBarDepth',
  'wingWidth',
  'baseHeight',
  'towerPlate',
  'courtWidth'
] as const;
export const IN_PLACE_MEASURE_IDS = [
  'hasNeighbours',
  'heightOverNeighbours',
  'frontLineUp',
  'depthOverNeighbours'
] as const;
export const OUTLINE_MEASURE_IDS = [
  'streetFeatures',
  'edgeJogs',
  'smallRoofParts',
  'mirrorFit'
] as const;

export type MeasureId =
  | (typeof LOT_MEASURE_IDS)[number]
  | (typeof PART_MEASURE_IDS)[number]
  | (typeof IN_PLACE_MEASURE_IDS)[number]
  | (typeof OUTLINE_MEASURE_IDS)[number];
export type Measures = Record<MeasureId, number>;

export interface MeasureDef {
  id: MeasureId;
  kind: MeasureKind;
  /** Floor area, height or density: left out of the score "without size". */
  size: boolean;
  damage?: DamageKind;
  words: (value: number) => string;
}

const percent = (value: number): string => `${Math.round(value * 100)}%`;
/** A count with its noun, singular for exactly one: "1 story", "3 stories". */
const counted = (value: number, one: string, many: string): string =>
  `${value} ${value === 1 ? one : many}`;
const stories = (value: number): string => counted(value, 'story', 'stories');
const metres = (value: number): string => `${Math.round(Math.abs(value))} m`;
const signed = (value: number, more: string, less: string, unit: (v: number) => string): string =>
  value >= 0 ? `${unit(value)} ${more}` : `${unit(value)} ${less}`;
const band = (value: number, what: string): string =>
  `builds on ${percent(value)} of the ground ${what}`;

const def = (
  id: MeasureId,
  kind: MeasureKind,
  words: (value: number) => string,
  extra: { size?: boolean; damage?: DamageKind } = {}
): MeasureDef => ({ id, kind, size: extra.size ?? false, damage: extra.damage, words });

export const MEASURES: readonly MeasureDef[] = [
  def('coverage', 'lot', (v) => `covers ${percent(v)} of the lot`, { damage: 'court' }),
  def('floorAreaRatio', 'lot', (v) => `has ${v.toFixed(1)} times the lot's area in floor`, {
    size: true
  }),
  def('topStories', 'lot', (v) => `rises to ${stories(Math.round(v))}`, {
    size: true,
    damage: 'roof'
  }),
  def('meanStories', 'lot', (v) => `averages ${v.toFixed(1)} stories where it is built`, {
    size: true
  }),
  def('roofLevels', 'lot', (v) => `has ${counted(Math.round(v), 'roof level', 'roof levels')}`, {
    damage: 'roof'
  }),
  def('wallPerArea', 'lot', (v) => `has ${v.toFixed(1)} times the wall of a square`),
  def('stepPerArea', 'lot', (v) => `has roof steps ${v.toFixed(1)} sides of its square long`, {
    damage: 'roof'
  }),
  def('hullFill', 'lot', (v) => `fills ${percent(v)} of the simplest outline around it`),
  def('enclosedCourt', 'lot', (v) => `encloses ${percent(v)} of the lot as a court`, {
    damage: 'court'
  }),
  def('upperShare', 'lot', (v) => `has ${percent(v)} of its footprint above half its height`, {
    damage: 'roof'
  }),
  def('crownShare', 'lot', (v) => `has ${percent(v)} of its footprint within a story of its top`, {
    damage: 'roof'
  }),
  def('builtNearStreet', 'lot', (v) => band(v, 'within 7 m of the street'), {
    damage: 'street'
  }),
  def('builtMiddle', 'lot', (v) => band(v, '7 to 14 m from the street')),
  def('builtDeep', 'lot', (v) => band(v, '14 to 21 m from the street')),
  def('builtRear', 'lot', (v) => `builds on ${percent(v)} of the rear 30% of the lot`, {
    damage: 'street'
  }),
  def('logLotArea', 'lot', (v) => `stands on a lot of ${Math.round(Math.exp(v))} m²`),
  def('logHomes', 'lot', (v) => `holds ${Math.round(Math.exp(v))} homes`),
  def(
    'streetBarDepth',
    'part',
    (v) => (v ? `has a street bar ${metres(v)} deep` : 'has no street bar'),
    {
      damage: 'street'
    }
  ),
  def('wingWidth', 'part', (v) => (v ? `has side wings ${metres(v)} wide` : 'has no side wing')),
  def(
    'baseHeight',
    'part',
    (v) => (v ? `stands on a base of ${stories(Math.round(v))}` : 'stands on no base'),
    { damage: 'roof' }
  ),
  def(
    'towerPlate',
    'part',
    (v) => (v ? `carries a tower of ${Math.round(v)} m² a floor` : 'carries no tower'),
    { size: true }
  ),
  def(
    'courtWidth',
    'part',
    (v) => (v ? `opens on a court ${metres(v)} wide` : 'opens on no court'),
    {
      damage: 'court'
    }
  ),
  def('hasNeighbours', 'in-place', (v) => (v ? 'has buildings beside it' : 'has none beside it')),
  def(
    'heightOverNeighbours',
    'in-place',
    (v) =>
      signed(v, 'taller than its neighbours', 'shorter than its neighbours', (x) =>
        stories(Math.abs(Math.round(x * 10) / 10))
      ),
    { size: true, damage: 'roof' }
  ),
  def(
    'frontLineUp',
    'in-place',
    (v) => signed(v, 'behind its neighbours', 'in front of its neighbours', metres),
    { damage: 'street' }
  ),
  def('depthOverNeighbours', 'in-place', (v) =>
    signed(v, 'deeper than its neighbours', 'shallower than its neighbours', metres)
  ),
  def(
    'streetFeatures',
    'outline',
    (v) => `has ${v.toFixed(2)} bays or notches per 10 m of street face`,
    { damage: 'face' }
  ),
  def('edgeJogs', 'outline', (v) => `steps its walls ${v.toFixed(2)} times per 10 m`, {
    damage: 'face'
  }),
  def(
    'smallRoofParts',
    'outline',
    (v) => (v ? `carries ${counted(v, 'small roof part', 'small roof parts')}` : 'carries none'),
    { damage: 'roof-part' }
  ),
  def('mirrorFit', 'outline', (v) => `mirrors ${percent(v)} of its ground`, {
    damage: 'symmetry'
  })
];

/** The measures in a fixed order, as a vector the judge reads. */
export function measureVector(x: Measures, ids?: readonly MeasureId[]): Float64Array {
  const order = ids ?? MEASURES.map((m) => m.id);
  const out = new Float64Array(order.length);
  order.forEach((id, k) => {
    out[k] = x[id];
  });
  return out;
}
