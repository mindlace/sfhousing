/**
 * How dark a wall's foot may get: MapLibre's fill-extrusion holds a wall's gradient between a floor
 * and full light, and the floor falls as the light gets stronger. The mesh shader and the pipeline
 * both read it here, since a hand-made tower's walls are stored as the shader will light them.
 */
export const WALL_LIGHT = {
  /** The floor under a light of intensity 1. */
  strongest: 0.7,
  /** The floor under a light of intensity 0. */
  weakest: 0.98
} as const;

/** The light's intensity on the map: MapLibre's default, as no style of ours names a light. */
export const MAP_LIGHT_INTENSITY = 0.5;

/** The least of its light a wall keeps on the map. */
export const WALL_LIGHT_FLOOR =
  WALL_LIGHT.strongest + (WALL_LIGHT.weakest - WALL_LIGHT.strongest) * (1 - MAP_LIGHT_INTENSITY);
