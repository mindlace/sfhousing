// LotLooksLayer (docs/dev/map-interfaces.md "Lot looks"): the lots' looks between two days, as
// one composite over the geometry `lookGeometry` builds once per `setLotLooks`. Paths (the
// before outline, the tape's base and dashes, the slab's edge, the floor lines, the unbuilt
// outline), flat polygons (sand with its dots in the fragment shader, slab, at LOOK_FLAT_Z), the
// stalled floors (extruded solids), the marks and the tags' stems (one instanced layer, a shape
// per look) and the tags (text on a pill), every one with the WindowExtension: the GPU hides a
// look outside its days and zooms, so `setTime` sets no prop and nothing here runs per frame. A
// theme change makes a new layer over the same geometry: only colours change.
import {
  CompositeLayer,
  type CompositeLayerProps,
  type DefaultProps,
  type GetPickingInfoParams,
  type Layer,
  type PickingInfo,
  type UpdateParameters
} from '@deck.gl/core';
import { PathLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';
import { LookMarkLayer } from './look-mark-layer';
import type { LookGeometry, LookPaths, LookPoints } from './lot-looks';
import type { TimelineClock } from './types';
import { SandDotsExtension } from './sand-dots-extension';
import { WindowExtension } from './window-extension';
import { TAG_PAD_X_PX, TAG_PAD_Y_PX, TAG_PILL_H_PX, TAG_STEM_PX, TAG_TEXT_PX } from './constants';
import { LABEL_FONT_FAMILY, LABEL_FONT_WEIGHT } from '../height/labels';
import { TOKENS, hexToRgba, type RGBA, type TokenName } from '../palette';
import type { Theme } from '../types';

export { TAG_PILL_H_PX, TAG_STEM_PX };

/** Line widths in px (the owner's chosen mockups). */
const BEFORE_PX = 2.5;
const TAPE_BASE_PX = 5;
const TAPE_DASH_PX = 3.5;
const SLAB_EDGE_PX = 2;
const FLOOR_LINE_PX = 1.5;
const WIRE_PX = 1.5;
/** Every character a tag can hold: '+1,200', '−52'. */
const TAG_CHARS = '+\u22120123456789,';
/**
 * Pushes the stalled floors' faces back in depth, so the floor lines and the outline drawn on
 * them win without z-fighting. luma's WebGL device passes `depthBias` and `depthBiasSlopeScale`
 * to polygonOffset's factor and units in that order; equal values make the order moot.
 */
export const FLOOR_DEPTH_BIAS = 2;

type Accessor<T> = (o: unknown, info: { index: number }) => T;

const rgba = (theme: Theme, name: TokenName): RGBA => hexToRgba(TOKENS[theme][name]);
const rgb01 = (theme: Theme, name: TokenName): [number, number, number] => {
  const [r, g, b] = rgba(theme, name);
  return [r / 255, g / 255, b / 255];
};

type _LotLooksLayerProps = {
  geometry: LookGeometry;
  /** Shared clock, mutated in place by `setTime`; the extension reads `day` in `draw`. */
  clock: TimelineClock;
  theme: Theme;
  /** The basemap layer to draw under (MapLibre interleaving); passed to every sublayer. */
  beforeId?: string;
  /**
   * The mesh layer draws the sand, the slabs and the stalled floors (mesh lots stage 2): true
   * omits those sublayers; their edges and floor lines, the outlines, tape, wire, marks and tags
   * stay. False (the default) draws every look.
   */
  moved?: boolean;
};

export type LotLooksLayerProps = _LotLooksLayerProps & CompositeLayerProps;

const defaultProps: DefaultProps<LotLooksLayerProps> = {
  geometry: { type: 'object', value: null as unknown as LookGeometry },
  clock: { type: 'object', value: null as unknown as TimelineClock },
  theme: 'light',
  moved: false
};

/** Per-sublayer accessors of the extension: the record's window and gate, read at call time. */
interface Reads {
  getLookWindow: Accessor<number[]>;
  getLookGate: Accessor<number[]>;
  /** The record's gate point (its anchor), from which the sand's dots are laid. */
  getSandAnchor: Accessor<number[]>;
}

function readsFor(g: LookGeometry, record: Uint32Array): Reads {
  const w = [0, 0];
  const q = [0, 0, 0, 0];
  const a = [0, 0];
  return {
    getSandAnchor: (_, { index }) => {
      const r = 2 * record[index];
      a[0] = g.point[r];
      a[1] = g.point[r + 1];
      return a;
    },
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
  | 'outlines'
  | 'tapeBase'
  | 'tapeDashes'
  | 'sand'
  | 'slabs'
  | 'slabEdges'
  | 'floors'
  | 'floorLines'
  | 'wire'
  | 'marks'
  | 'tagStems'
  | 'tags';
/** Each sublayer and the geometry it draws (a slab's edge is its slab's rings). */
const SOURCE: Record<
  Sublayer,
  Exclude<keyof LookGeometry, 'records' | 'window' | 'gate' | 'point' | 'floorHeight'>
> = {
  outlines: 'outlines',
  tapeBase: 'tapeBase',
  tapeDashes: 'tapeDashes',
  sand: 'sand',
  slabs: 'slabs',
  slabEdges: 'slabs',
  floors: 'floors',
  floorLines: 'floorLines',
  wire: 'wire',
  marks: 'marks',
  tagStems: 'tagStems',
  tags: 'tags'
};

/** The sublayers the mesh layer draws instead when `moved`. */
const MOVED: ReadonlySet<Sublayer> = new Set<Sublayer>(['sand', 'slabs', 'floors']);

/** Fixed: one lot looks layer per map, pickable. */
const FIXED = { id: 'timeline-lots', pickable: true } as const;

export class LotLooksLayer extends CompositeLayer<_LotLooksLayerProps> {
  static layerName = 'LotLooksLayer';
  static defaultProps = defaultProps;

  declare state: {
    ext: WindowExtension;
    sandExt: SandDotsExtension;
    /** Per sublayer, built once per geometry: its binary data (null: nothing to draw) and reads. */
    subs: Record<Sublayer, { data: object | null; reads: Reads }>;
    /** Sublayer id → the record of each of its objects (picking). */
    records: Map<string, Uint32Array>;
    /** The stalled floors' heights, per polygon. */
    getFloorHeight: Accessor<number>;
  };

  constructor(...propObjects: Partial<LotLooksLayerProps>[]) {
    super(...propObjects, FIXED);
  }

  // The sublayers' data objects and accessors change only with the geometry, so a theme change
  // (a clone with a new `theme`) recomputes the colours and nothing else.
  updateState({ props, oldProps }: UpdateParameters<this>) {
    if (!this.state.sandExt) this.setState({ sandExt: new SandDotsExtension() });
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
    const height = g.floorHeight;
    this.setState({
      subs,
      records,
      getFloorHeight: (_: unknown, { index }: { index: number }) => height[index]
    });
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
    const { theme, beforeId, moved } = this.props;
    const { ext, sandExt, subs } = this.state;
    const flat = { parameters: { depthWriteEnabled: false } };
    /** The sublayer's own props, or null when it has nothing to draw. */
    const props = (s: Sublayer) =>
      subs[s].data === null || (moved && MOVED.has(s))
        ? null
        : this.getSubLayerProps({
            id: s,
            data: subs[s].data,
            extensions: [ext],
            getLookWindow: subs[s].reads.getLookWindow,
            getLookGate: subs[s].reads.getLookGate,
            ...(beforeId ? { beforeId } : {})
          });
    /** A path on the ground (no depth write) or, `solid`, in the air (writing depth). */
    const path = (s: Sublayer, color: RGBA, width: number, solid = false) => {
      const p = props(s);
      return (
        p &&
        new PathLayer({
          ...p,
          ...(solid ? {} : flat),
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
    const sand = props('sand');
    const floors = props('floors');
    const marks = props('marks');
    const stems = props('tagStems');
    const tags = props('tags');
    // Drawn over buildings from afar: no depth test.
    const over = { parameters: { depthWriteEnabled: false, depthCompare: 'always' as const } };
    const layers = [
      sand &&
        new SolidPolygonLayer({
          ...sand,
          ...flat,
          extensions: [ext, sandExt],
          getSandAnchor: subs.sand.reads.getSandAnchor,
          sandDotColor: rgb01(theme, 'look-sand-dot'),
          _normalize: false,
          _windingOrder: 'CW',
          extruded: false,
          getFillColor: rgba(theme, 'look-sand')
        } as ConstructorParameters<typeof SolidPolygonLayer>[0]),
      polygon('slabs', rgba(theme, 'look-stalled')),
      path('slabEdges', rgba(theme, 'look-stalled-edge'), SLAB_EDGE_PX),
      path('outlines', rgba(theme, 'look-before'), BEFORE_PX),
      path('tapeBase', rgba(theme, 'look-tape-dark'), TAPE_BASE_PX),
      path('tapeDashes', rgba(theme, 'look-tape'), TAPE_DASH_PX),
      // Real solids: depth-tested and writing depth, as buildings and timeline parts do.
      floors &&
        new SolidPolygonLayer({
          ...floors,
          _normalize: false,
          _windingOrder: 'CW',
          extruded: true,
          getElevation: this.state.getFloorHeight,
          getFillColor: rgba(theme, 'look-stalled'),
          parameters: { depthBias: FLOOR_DEPTH_BIAS, depthBiasSlopeScale: FLOOR_DEPTH_BIAS }
        }),
      path('floorLines', rgba(theme, 'look-stalled-edge'), FLOOR_LINE_PX, true),
      path('wire', rgba(theme, 'look-unbuilt'), WIRE_PX, true),
      marks && new LookMarkLayer({ ...marks, theme, ...over }),
      stems && new LookMarkLayer({ ...stems, theme, ...over }),
      tags &&
        new TextLayer<Tag>({
          ...tags,
          ...over,
          getPosition: (d: Tag) => d.position,
          getText: (d: Tag) => d.text,
          getSize: TAG_TEXT_PX,
          sizeUnits: 'pixels',
          fontFamily: LABEL_FONT_FAMILY,
          fontWeight: LABEL_FONT_WEIGHT,
          characterSet: TAG_CHARS,
          getColor: rgba(theme, 'look-tag-text'),
          getTextAnchor: 'middle',
          getAlignmentBaseline: 'center',
          background: true,
          getBackgroundColor: rgba(theme, 'look-tag'),
          backgroundPadding: [TAG_PAD_X_PX, TAG_PAD_Y_PX],
          backgroundBorderRadius: TAG_PILL_H_PX / 2,
          // The pill sits on its stem.
          getPixelOffset: [0, -(TAG_STEM_PX + TAG_PILL_H_PX / 2)],
          billboard: true
        })
    ];
    return layers.filter((l) => !!l) as unknown as Layer[];
  }
}

/** A tag as the TextLayer reads it. */
interface Tag {
  position: [number, number, number];
  text: string;
}

/**
 * A sublayer's data: paths and polygons by start index, points as positions; tags as objects (the
 * TextLayer lays out each text's characters).
 */
function binary(s: Sublayer, part: LookPaths | LookPoints): object {
  if ('text' in part) {
    const { positions: p, text } = part as LookGeometry['tags'];
    return text.map((t, i): Tag => ({ position: [p[3 * i], p[3 * i + 1], p[3 * i + 2]], text: t }));
  }
  if (!('startIndices' in part)) {
    const markOf = (part as LookPoints & { markOf: Float32Array }).markOf;
    return {
      length: part.length,
      attributes: {
        getPosition: { value: part.positions, size: 3 },
        getMarkOf: { value: markOf, size: 1 }
      }
    };
  }
  const key = s === 'sand' || s === 'slabs' || s === 'floors' ? 'getPolygon' : 'getPath';
  return {
    length: part.length,
    startIndices: part.startIndices,
    attributes: { [key]: { value: part.positions, size: 3 } }
  };
}
