// LotLooksLayer (docs/dev/map-interfaces.md "Lot looks"): the lots' looks between two days, as
// one composite over the geometry `lookGeometry` builds once per `setLotLooks`. Paths (the
// before outline, the tape's base and dashes, the slab's edge), flat polygons (sand, slab, at
// LOOK_FLAT_Z), points (the sand's dots) and the marks, every one with the WindowExtension: the
// GPU hides a look outside its days and zooms, so `setTime` sets no prop and nothing here runs
// per frame. A theme change makes a new layer over the same geometry: only colours change.
import {
  CompositeLayer,
  type CompositeLayerProps,
  type DefaultProps,
  type GetPickingInfoParams,
  type Layer,
  type PickingInfo,
  type UpdateParameters
} from '@deck.gl/core';
import { PathLayer, ScatterplotLayer, SolidPolygonLayer } from '@deck.gl/layers';
import { LOOK_MARK_PX } from './constants';
import type { LookGeometry, LookPaths, LookPoints } from './lot-looks';
import type { TimelineClock } from './types';
import { WindowExtension } from './window-extension';
import { TOKENS, hexToRgba, type RGBA, type TokenName } from '../palette';
import { LOT_LOOK, type Theme } from '../types';

/** Line widths in px (the owner's chosen mockups). */
const BEFORE_PX = 2.5;
const TAPE_BASE_PX = 5;
const TAPE_DASH_PX = 3.5;
const SLAB_EDGE_PX = 2;
/** A sand dot's radius in metres, and at least this in px. */
const SAND_DOT_M = 0.32;
const SAND_DOT_MIN_PX = 0.6;
/** A mark's rim in px. */
const MARK_RIM_PX = 2;

type Accessor<T> = (o: unknown, info: { index: number }) => T;

const rgba = (theme: Theme, name: TokenName): RGBA => hexToRgba(TOKENS[theme][name]);

/** A mark's fill and rim per look it stands for: the look's own colours. */
const MARK_TOKENS: Partial<Record<number, [fill: TokenName, rim: TokenName]>> = {
  [LOT_LOOK.before]: ['land', 'look-before'],
  [LOT_LOOK.demolition]: ['look-tape', 'look-tape-dark'],
  [LOT_LOOK.cleared]: ['look-sand', 'look-sand-dot'],
  [LOT_LOOK.slab]: ['look-stalled', 'look-stalled-edge']
};
const MARK_FALLBACK: [TokenName, TokenName] = ['land', 'look-before'];

type _LotLooksLayerProps = {
  geometry: LookGeometry;
  /** Shared clock, mutated in place by `setTime`; the extension reads `day` in `draw`. */
  clock: TimelineClock;
  theme: Theme;
  /** The basemap layer to draw under (MapLibre interleaving); passed to every sublayer. */
  beforeId?: string;
};

export type LotLooksLayerProps = _LotLooksLayerProps & CompositeLayerProps;

const defaultProps: DefaultProps<LotLooksLayerProps> = {
  geometry: { type: 'object', value: null as unknown as LookGeometry },
  clock: { type: 'object', value: null as unknown as TimelineClock },
  theme: 'light'
};

/** Per-sublayer accessors of the extension: the record's window and gate, read at call time. */
interface Reads {
  getLookWindow: Accessor<number[]>;
  getLookGate: Accessor<number[]>;
}

function readsFor(g: LookGeometry, record: Uint32Array): Reads {
  const w = [0, 0];
  const q = [0, 0, 0, 0];
  return {
    getLookWindow: (_, { index }) => {
      const r = 2 * record[index];
      w[0] = g.window[r];
      w[1] = g.window[r + 1];
      return w;
    },
    getLookGate: (_, { index }) => {
      const r = 4 * record[index];
      q[0] = g.gate[r];
      q[1] = g.gate[r + 1];
      q[2] = g.gate[r + 2];
      q[3] = g.gate[r + 3];
      return q;
    }
  };
}

type Sublayer =
  'outlines' | 'tapeBase' | 'tapeDashes' | 'sand' | 'sandDots' | 'slabs' | 'slabEdges' | 'marks';
/** Each sublayer and the geometry it draws (a slab's edge is its slab's rings). */
const SOURCE: Record<Sublayer, Exclude<keyof LookGeometry, 'records' | 'window' | 'gate'>> = {
  outlines: 'outlines',
  tapeBase: 'tapeBase',
  tapeDashes: 'tapeDashes',
  sand: 'sand',
  sandDots: 'sandDots',
  slabs: 'slabs',
  slabEdges: 'slabs',
  marks: 'marks'
};

/** Fixed: one lot looks layer per map, pickable. */
const FIXED = { id: 'timeline-lots', pickable: true } as const;

export class LotLooksLayer extends CompositeLayer<_LotLooksLayerProps> {
  static layerName = 'LotLooksLayer';
  static defaultProps = defaultProps;

  declare state: {
    ext: WindowExtension;
    /** Per sublayer, built once per geometry: its binary data (null: nothing to draw) and reads. */
    subs: Record<Sublayer, { data: object | null; reads: Reads }>;
    /** Sublayer id → the record of each of its objects (picking). */
    records: Map<string, Uint32Array>;
  };

  constructor(...propObjects: Partial<LotLooksLayerProps>[]) {
    super(...propObjects, FIXED);
  }

  // The sublayers' data objects and accessors change only with the geometry, so a theme change
  // (a clone with a new `theme`) recomputes the colours and nothing else.
  updateState({ props, oldProps }: UpdateParameters<this>) {
    if (props.clock !== oldProps.clock)
      this.setState({ ext: new WindowExtension({ clock: props.clock }) });
    if (props.geometry === oldProps.geometry) return;
    const g = props.geometry;
    const subs = {} as LotLooksLayer['state']['subs'];
    const records = new Map<string, Uint32Array>();
    for (const s of Object.keys(SOURCE) as Sublayer[]) {
      const part = g[SOURCE[s]];
      subs[s] = {
        data: part.length === 0 ? null : binary(s, part),
        reads: readsFor(g, part.record)
      };
      records.set(`${this.props.id}-${s}`, part.record);
    }
    this.setState({ subs, records });
  }

  getPickingInfo({ info, sourceLayer }: GetPickingInfoParams): PickingInfo {
    const record = sourceLayer ? this.state.records.get(sourceLayer.id) : undefined;
    if (record && info.index >= 0 && info.index < record.length) {
      info.index = record[info.index];
      info.object = undefined;
    } else info.index = -1;
    return info;
  }

  renderLayers(): Layer[] {
    const { geometry: g, theme, beforeId } = this.props;
    const { ext, subs } = this.state;
    const flat = { parameters: { depthWriteEnabled: false } };
    /** The sublayer's own props, or null when it has nothing to draw. */
    const props = (s: Sublayer) =>
      subs[s].data === null
        ? null
        : this.getSubLayerProps({
            id: s,
            data: subs[s].data,
            extensions: [ext],
            ...subs[s].reads,
            ...(beforeId ? { beforeId } : {})
          });
    const path = (s: Sublayer, color: RGBA, width: number) => {
      const p = props(s);
      return (
        p &&
        new PathLayer({
          ...p,
          ...flat,
          _pathType: 'open',
          getColor: color,
          getWidth: width,
          widthUnits: 'pixels',
          jointRounded: true,
          billboard: true
        })
      );
    };
    const polygon = (s: Sublayer, color: RGBA) => {
      const p = props(s);
      return (
        p &&
        new SolidPolygonLayer({
          ...p,
          ...flat,
          _normalize: false,
          _windingOrder: 'CW',
          extruded: false,
          getFillColor: color
        })
      );
    };
    const dots = props('sandDots');
    const marks = props('marks');
    const markOf = g.marks.markOf;
    const markColour =
      (k: 0 | 1) =>
      (_: unknown, { index }: { index: number }) =>
        rgba(theme, (MARK_TOKENS[markOf[index]] ?? MARK_FALLBACK)[k]);
    const layers = [
      polygon('sand', rgba(theme, 'look-sand')),
      dots &&
        new ScatterplotLayer({
          ...dots,
          ...flat,
          getFillColor: rgba(theme, 'look-sand-dot'),
          getRadius: SAND_DOT_M,
          radiusUnits: 'meters',
          radiusMinPixels: SAND_DOT_MIN_PX
        }),
      polygon('slabs', rgba(theme, 'look-stalled')),
      path('slabEdges', rgba(theme, 'look-stalled-edge'), SLAB_EDGE_PX),
      path('outlines', rgba(theme, 'look-before'), BEFORE_PX),
      path('tapeBase', rgba(theme, 'look-tape-dark'), TAPE_BASE_PX),
      path('tapeDashes', rgba(theme, 'look-tape'), TAPE_DASH_PX),
      marks &&
        new ScatterplotLayer({
          ...marks,
          getFillColor: markColour(0),
          getLineColor: markColour(1),
          updateTriggers: { ...marks.updateTriggers, getFillColor: theme, getLineColor: theme },
          getRadius: LOOK_MARK_PX / 2,
          radiusUnits: 'pixels',
          stroked: true,
          getLineWidth: MARK_RIM_PX,
          lineWidthUnits: 'pixels',
          billboard: true,
          // Marks stand above whatever hides the lot from afar: no depth test.
          parameters: { depthWriteEnabled: false, depthCompare: 'always' }
        })
    ];
    return layers.filter((l) => !!l) as unknown as Layer[];
  }
}

/** A sublayer's binary data: paths and polygons by start index, points as positions. */
function binary(s: Sublayer, part: LookPaths | LookPoints): object {
  if (!('startIndices' in part))
    return { length: part.length, attributes: { getPosition: { value: part.positions, size: 3 } } };
  const key = s === 'sand' || s === 'slabs' ? 'getPolygon' : 'getPath';
  return {
    length: part.length,
    startIndices: part.startIndices,
    attributes: { [key]: { value: part.positions, size: 3 } }
  };
}
