// PressedGroundLayer (docs/dev/map-interfaces.md "Picking"): the ground in deck's pick. Deck draws
// its pick into its own buffer, where MapLibre's terrain is not, so this puts the ground under the
// pressed pixel there: depth and no colour, so it is never the hit itself, only what hides a look
// behind it. LotLooksLayer draws it first, in the pick alone (`filterSubLayer`). `draw` reads the
// shared view, so a pick sets no prop.
import { Layer, type DefaultProps, type LayerProps, type Viewport } from '@deck.gl/core';
import { Geometry, Model } from '@luma.gl/engine';
import type { ShaderModule } from '@luma.gl/shadertools';
import { FLAT_VIEW, type GroundView } from '../ground/map-ground';
import type { PixelGround } from '../ground/pixel';

/**
 * The ground in the viewport's -1 to 1 space: its height on screen, its depth there, and how much
 * farther it is for each unit up the screen.
 */
type PressedGroundModuleProps = { y: number; depth: number; rise: number };

/**
 * How much faster than level ground it recedes up the screen: as a slope of about 1 in 4 falling
 * away does, seen from 30 degrees up.
 */
const FALL = 2;

/**
 * The ground round a pressed point, for the few pixels a pick reaches. Exact on the point's row.
 * Above it the ground is farther, by FALL; below it is nearer, and is left at the point's depth,
 * so a slope facing the eye hides nothing on itself.
 */
export function pressedGround(
  viewport: Viewport,
  { lngLat, groundM }: PixelGround
): PressedGroundModuleProps {
  const at = (lng: number, lat: number) => {
    const [, y, depth] = viewport.project([lng, lat, groundM]);
    return { y: 1 - (2 * y) / viewport.height, depth };
  };
  const here = at(lngLat[0], lngLat[1]);
  const [x, y] = viewport.projectFlat(lngLat);
  const [eyeX, eyeY] = viewport.cameraPosition;
  // a hundredth of the way on from the eye, level; from straight above it is no way at all
  const [lng, lat] = viewport.unprojectFlat([x + (x - eyeX) / 100, y + (y - eyeY) / 100]);
  const on = at(lng, lat);
  const up = on.y - here.y;
  return { ...here, rise: up > 1e-6 ? Math.max(0, (FALL * (on.depth - here.depth)) / up) : 0 };
}

const uniformBlock = /* glsl */ `\
layout(std140) uniform pressedGroundUniforms {
  float y;
  float depth;
  float rise;
} pressedGround;
`;

const pressedGroundModule = {
  name: 'pressedGround',
  vs: uniformBlock,
  uniformTypes: { y: 'f32', depth: 'f32', rise: 'f32' }
} as const satisfies ShaderModule<PressedGroundModuleProps>;

// Two bands across the screen, meeting at the point's row; deck's scissor keeps the picked pixels.
const vs = /* glsl */ `\
#version 300 es
#define SHADER_NAME pressed-ground-layer-vertex-shader

in vec2 positions; // x: -1 or 1; y: -1 below the row, 0 on it, 1 above

void main(void) {
  float up = 2.0 * positions.y;
  gl_Position = vec4(
    positions.x, pressedGround.y + up, pressedGround.depth + pressedGround.rise * max(up, 0.0), 1.0
  );
}
`;

const fs = /* glsl */ `\
#version 300 es
#define SHADER_NAME pressed-ground-layer-fragment-shader

precision highp float;

out vec4 fragColor;

void main(void) {
  fragColor = vec4(0.0);
}
`;

type _PressedGroundLayerProps = {
  /** The map's ground view: `pressed` is set during a pick. */
  view: GroundView;
};

export type PressedGroundLayerProps = _PressedGroundLayerProps & LayerProps;

const defaultProps: DefaultProps<PressedGroundLayerProps> = {
  view: { type: 'object', value: FLAT_VIEW }
};

export class PressedGroundLayer extends Layer<_PressedGroundLayerProps> {
  static layerName = 'PressedGroundLayer';
  static defaultProps = defaultProps;

  declare state: { model?: Model };

  getShaders() {
    return super.getShaders({ vs, fs, modules: [pressedGroundModule] });
  }

  initializeState() {
    this.state.model = new Model(this.context.device, {
      ...this.getShaders(),
      id: this.props.id,
      geometry: new Geometry({
        topology: 'triangle-strip',
        attributes: {
          positions: {
            size: 2,
            value: new Float32Array([-1, -1, 1, -1, -1, 0, 1, 0, -1, 1, 1, 1])
          }
        }
      })
    });
  }

  draw() {
    const { model } = this.state;
    const { pressed } = this.props.view;
    if (!model || !pressed) return;
    model.shaderInputs.setProps({ pressedGround: pressedGround(this.context.viewport, pressed) });
    model.draw(this.context.renderPass);
  }
}
