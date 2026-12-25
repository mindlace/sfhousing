// What the mesh layer's shader draws on the faces of a carved house front (the FRONT define,
// docs/dev/mesh-lots.md "House fronts"): windows, doors, rails, cornice lines and treads, all from
// the 16 bytes a vertex carries (src/lib/data/front-faces.ts).
import { FRONT_DRAWN, FRONT_FLAG, FRONT_KIND } from '$lib/data/front-faces';
import type { Theme } from '../types';
import type { Vec3 } from './look';

/** What is drawn on a front, each a colour of its own. */
const COLOR_NAMES = [
  'trim',
  'shade',
  'glass',
  'garage',
  'leaf',
  'steps',
  'tread',
  'awning',
  'roof'
] as const;
type FrontColorName = (typeof COLOR_NAMES)[number];

/**
 * Each colour as a share of the lot's own, red, green and blue, so that a tinted lot's detail is
 * tinted with it. Every colour of a front is here.
 */
export const FRONT_COLORS: Record<Theme, Record<FrontColorName, Vec3>> = {
  light: {
    // window frames, belts, the light line of a cornice
    trim: [1.06, 1.06, 1.06],
    // the shadow under a line, a recess's sides
    shade: [0.78, 0.78, 0.78],
    glass: [0.56, 0.59, 0.63],
    garage: [0.88, 0.88, 0.88],
    // a door's leaf, a shop's doorway
    leaf: [0.5, 0.5, 0.5],
    // it lies open to the light: darker, to come out near the walls
    steps: [0.74, 0.74, 0.74],
    tread: [0.59, 0.59, 0.59],
    awning: [0.36, 0.36, 0.36],
    roof: [0.84, 0.84, 0.84]
  },
  dark: {
    // a frame is half a pixel wide at zoom 18, and the walls are near black: more than in the light
    trim: [1.5, 1.5, 1.5],
    shade: [0.68, 0.68, 0.68],
    glass: [0.5, 0.5, 0.5],
    garage: [0.82, 0.82, 0.82],
    leaf: [0.5, 0.5, 0.5],
    steps: [0.56, 0.56, 0.56],
    tread: [0.45, 0.45, 0.45],
    awning: [0.36, 0.36, 0.36],
    roof: [0.8, 0.8, 0.8]
  }
};

/** The theme's colours as `u_frontColors` takes them. */
export const frontColorUniform = (theme: Theme): Float32Array =>
  new Float32Array(COLOR_NAMES.flatMap((name) => FRONT_COLORS[theme][name]));

/** `const int NAME = 3;` for each entry. */
const constants = (prefix: string, values: Record<string, number>): string =>
  Object.entries(values)
    .map(([name, value]) => `const int ${prefix}_${name.toUpperCase()} = ${value};`)
    .join('\n');

/**
 * vec3 frontColor(vec3 wallColor, float along, float height, float metresPerPixel) and its helpers.
 * `along` and `height` are the fragment's place on its wall, metres from its left end and above the
 * level its floors count from; `metresPerPixel` is the wall a page pixel covers, by which the
 * detail fades. The host declares the face's constants: v_wallSize (length, top, floor height,
 * window width, metres), v_wallHas (kind, columns, tone as a share, flags) and v_wallRake (how far
 * the top falls to the left and the right end, metres). It takes derivatives, so it must run before
 * any discard, and it discards nothing itself.
 */
export const FRONT_DETAIL_GLSL = `
uniform vec3 u_frontColors[${COLOR_NAMES.length}];
${constants('COLOR', Object.fromEntries(COLOR_NAMES.map((name, i) => [name, i])))}
${constants('KIND', FRONT_KIND)}
${constants('FLAG', FRONT_FLAG)}
const float RAIL_PAST = ${FRONT_DRAWN.railPastM.toFixed(2)};
const float CORNICE = ${FRONT_DRAWN.corniceM.toFixed(2)};
const float CORNICE_END = ${(FRONT_DRAWN.corniceM + FRONT_DRAWN.corniceShadeM).toFixed(2)};

bool hasFlag(int flag) {
  return (int(v_wallHas.w + 0.5) & flag) != 0;
}

// How much of a pixel w wide, its middle at x, lies between a and b. An edge is as soft as a pixel
// and a line thinner than one is as faint as its share of it, so neither flickers.
float band(float x, float a, float b, float w) {
  return clamp((min(x + 0.5 * w, b) - max(x - 0.5 * w, a)) / w, 0.0, 1.0);
}
float rect(vec2 p, vec2 low, vec2 high, vec2 w) {
  return band(p.x, low.x, high.x, w.x) * band(p.y, low.y, high.y, w.y);
}
// How much of the pixel is on lines, each from a multiple of pitch to thick past it.
float lines(float x, float pitch, float thick, float w) {
  vec2 ends = vec2(x - 0.5 * w, x + 0.5 * w) / pitch;
  float share = thick / pitch;
  vec2 filled = floor(ends) * share + min(fract(ends), share);
  return clamp((filled.y - filled.x) * pitch / w, 0.0, 1.0);
}

// The fall of the wall's raked top a metre along; its two slopes have one pitch.
float rakeSlope() {
  return (v_wallRake.x + v_wallRake.y) / max(v_wallSize.x, 0.01);
}
// The wall's top at a place along it: level, or a ridge that falls to each end.
float topAt(float along) {
  float fall = v_wallRake.x + v_wallRake.y;
  if (fall <= 0.0) return v_wallSize.y;
  return v_wallSize.y - rakeSlope() * abs(along - v_wallSize.x * v_wallRake.x / fall);
}

// One window, q from the middle of its sill: a quiet frame, glass, and a rail across its middle or,
// when wide, uprights between its panes.
vec3 windowOn(vec3 c, vec3 trim, vec3 glass, vec2 q, vec2 size, bool isWide, vec2 w) {
  float side = 0.5 * size.x;
  c = mix(c, trim, rect(q, vec2(-side - 0.1, -0.1), vec2(side + 0.1, size.y + 0.1), w));
  float inside = rect(q, vec2(-side, 0.0), vec2(side, size.y), w);
  c = mix(c, glass, inside);
  if (isWide) {
    float panes = max(2.0, floor(size.x / 0.9 + 0.5));
    c = mix(c, trim, 0.7 * inside * lines(q.x + side + 0.04, size.x / panes, 0.08, w.x));
  } else {
    c = mix(c, trim, 0.6 * rect(q, vec2(-side, 0.5 * size.y - 0.04), vec2(side, 0.5 * size.y + 0.04), w));
  }
  return c;
}

// The wall's windows: v_wallHas.y across, one row a floor, each with its head clear of the top.
vec3 windowsOn(vec3 c, vec3 trim, vec3 shade, vec3 glass, int kind, vec2 at, vec2 w) {
  float columns = v_wallHas.y;
  float floorM = v_wallSize.z;
  if (columns < 0.5 || floorM < 0.5 || at.y < 0.0) return c;
  float cell = v_wallSize.x / columns;
  float width = min(v_wallSize.w, cell - 0.3);
  if (width < 0.3) return c;
  float middle = (clamp(floor(at.x / cell), 0.0, columns - 1.0) + 0.5) * cell;
  float storey = floor(at.y / floorM);
  float room = min(topAt(middle - 0.5 * width), topAt(middle + 0.5 * width)) - storey * floorM - 0.25;
  float sill = 0.85;
  float tall = min(1.65, floorM - 1.25);
  bool hasRail = hasFlag(FLAG_RAIL);
  if (hasRail) {
    sill = 0.25;
    tall = min(2.15, floorM - 0.7);
  } else if (kind == KIND_MODERN) {
    // a plain box's windows are a little larger, and have no rail across them
    sill = 0.8;
    tall = min(1.7, floorM - 1.15);
  } else if (kind == KIND_GABLE) {
    // the one under a ridge takes the height there is
    sill = 0.6;
    tall = min(1.3, room - sill);
  }
  if (tall < 0.5 || sill + tall > room) return c;
  vec2 q = vec2(at.x - middle, at.y - storey * floorM);
  bool isWide = hasFlag(FLAG_WIDE) || kind == KIND_MODERN;
  c = windowOn(c, trim, glass, q - vec2(0.0, sill), vec2(width, tall), isWide, w);
  if (hasRail) {
    float side = 0.5 * width + RAIL_PAST;
    c = mix(c, shade, 0.8 * rect(q, vec2(-side, 0.15), vec2(side, 0.95), w));
  }
  return c;
}

vec3 frontColor(vec3 wallColor, float along, float height, float metresPerPixel) {
  vec2 at = vec2(along, height);
  vec2 w = max(fwidth(at), vec2(1e-4));
  float shown = 1.0 - smoothstep(0.34, 0.56, metresPerPixel);
  if (shown <= 0.0) return wallColor;
  int kind = int(v_wallHas.x + 0.5);
  float lengthM = v_wallSize.x;
  float topM = v_wallSize.y;
  vec3 wall = wallColor * (1.0 + v_wallHas.z);
  vec3 trim = wall * u_frontColors[COLOR_TRIM];
  vec3 shade = wall * u_frontColors[COLOR_SHADE];
  // glass is as dark on a light house as on a dark one
  vec3 glass = wallColor * u_frontColors[COLOR_GLASS];
  vec3 leaf = wall * u_frontColors[COLOR_LEAF];
  vec3 c = wall;
  float middle = along - 0.5 * lengthM;

  if (kind == KIND_WALL || kind == KIND_BAY || kind == KIND_SIDE || kind == KIND_MODERN
    || kind == KIND_GABLE) {
    // a bay has one thin belt a floor
    if (kind == KIND_BAY && v_wallSize.z >= 0.5 && height < topM - 0.5) {
      c = mix(c, shade, 0.5 * lines(height + 0.1, v_wallSize.z, 0.1, w.y));
      c = mix(c, trim, 0.8 * lines(height, v_wallSize.z, 0.1, w.y));
    }
    c = windowsOn(c, trim, shade, glass, kind, at, w);
    // a thin line along the top and its shadow, which follow a gable's slopes
    if (hasFlag(FLAG_CORNICE) || kind == KIND_GABLE) {
      float under = topAt(along) - height;
      float wide = w.y + rakeSlope() * w.x;
      c = mix(c, trim, band(under, 0.0, CORNICE, wide));
      c = mix(c, shade, 0.7 * band(under, CORNICE, CORNICE_END, wide));
    }
  } else if (kind == KIND_GARAGE) {
    vec3 panel = wall * u_frontColors[COLOR_GARAGE];
    c = mix(panel, panel * u_frontColors[COLOR_SHADE], 0.5 * lines(height, max(topM, 0.4) / 4.0, 0.06, w.y));
    // the lintel's shadow
    c = mix(c, leaf, 0.6 * band(topM - height, 0.0, 0.14, w.y));
  } else if (kind == KIND_DOOR || kind == KIND_RECESS) {
    c = shade;
    if (kind == KIND_DOOR) {
      float side = min(0.5, 0.5 * lengthM - 0.1);
      float head = min(2.1, topM - 0.1);
      c = mix(c, trim, 0.7 * rect(vec2(middle, height), vec2(-side - 0.1, -1.0), vec2(side + 0.1, head + 0.1), w));
      c = mix(c, leaf, rect(vec2(middle, height), vec2(-side, -1.0), vec2(side, head), w));
    }
    if (hasFlag(FLAG_ARCH)) {
      // the wall comes down round the head of the opening
      float radius = min(0.5 * lengthM, topM);
      vec2 fromMiddle = vec2(middle, max(height - (topM - radius), 0.0));
      float past = length(fromMiddle) - radius;
      c = mix(c, wall, clamp(past / max(w.x, w.y) + 0.5, 0.0, 1.0));
    }
  } else if (kind == KIND_SHOP) {
    // glass over most of the width, a low plinth, a sign band over it and one dark doorway
    float side = 0.5 * lengthM - 0.35;
    float head = min(2.75, topM - 0.5);
    float inside = rect(vec2(middle, height), vec2(-side, 0.45), vec2(side, head), w);
    c = mix(c, glass, inside);
    if (side > 0.5) {
      float pane = 2.0 * side / max(2.0, floor(side / 0.95 + 0.5));
      c = mix(c, trim, 0.7 * inside * lines(middle + side + 0.05, pane, 0.1, w.x));
    }
    c = mix(c, leaf, rect(vec2(middle, height), vec2(-0.55, -1.0), vec2(0.55, min(2.4, head)), w));
    c = mix(c, trim, 0.8 * band(topM - height, 0.0, 0.14, w.y));
  } else if (kind == KIND_STEPS) {
    c = mix(wall * u_frontColors[COLOR_STEPS], wall * u_frontColors[COLOR_TREAD],
      lines(height, 0.3, 0.12, w.y));
  } else if (kind == KIND_TRIM) {
    c = trim;
  } else if (kind == KIND_EAVE) {
    c = mix(wall, shade, 0.2);
  } else if (kind == KIND_AWNING) {
    c = wallColor * u_frontColors[COLOR_AWNING];
  } else if (kind == KIND_ROOF) {
    c = wallColor * u_frontColors[COLOR_ROOF];
  }
  return mix(wallColor, c, shown);
}`;
