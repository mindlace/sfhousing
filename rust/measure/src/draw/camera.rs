//! A building seen from one side without perspective: which triangle or point is nearest at each
//! pixel, and whether a point stands outside the model.

use super::canvas::{Colour, between};
use crate::Triangle;
use crate::triangles::{length, normal};

/// A point this far outside the model is one the model misses, m.
pub(super) const MISSED_M: f64 = 1.0;
/// The model's colour in full light.
const SURFACE: [f64; 3] = [219.0, 214.0, 204.0];
/// Edges are drawn where the surface turns by more than this (the sum of its normal's changes), or
/// steps back by more than `STEP_M`.
const TURN: f64 = 0.12;
const STEP_M: f64 = 4.0;

type Place = [f64; 3];

fn dot(a: Place, b: Place) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// A place on the picture and how far from the eye it is, in metres from the middle.
pub(super) struct Seen {
    pub at: [f64; 2],
    pub depth: f64,
}

/// Looks at `middle`, which is in the middle of a picture of `size`.
pub(super) struct Camera {
    right: Place,
    forward: Place,
    up: Place,
    /// Pixels a metre.
    scale: f64,
    /// Pixels wide and high.
    size: [usize; 2],
    middle: Place,
}

impl Camera {
    /// `bearing` is how far the picture's right is anticlockwise from +x, and `tilt` how far the
    /// eye is above the horizon, in degrees.
    pub fn new(bearing: f64, tilt: f64, scale: f64, size: [usize; 2], middle: Place) -> Camera {
        let (sin, cos) = bearing.to_radians().sin_cos();
        let (rise, level) = tilt.to_radians().sin_cos();
        Camera {
            right: [cos, sin, 0.0],
            forward: [-sin * level, cos * level, -rise],
            up: [-sin * rise, cos * rise, level],
            scale,
            size,
            middle,
        }
    }

    pub fn see(&self, place: Place) -> Seen {
        let from = [0, 1, 2].map(|k| place[k] - self.middle[k]);
        let [width, height] = self.size.map(|side| side as f64 / 2.0);
        Seen {
            at: [
                width + dot(from, self.right) * self.scale,
                height - dot(from, self.up) * self.scale,
            ],
            depth: dot(from, self.forward),
        }
    }

    /// Light from the left, behind the eye and above.
    fn light(&self) -> Place {
        let [x, y, _] = self.forward;
        let light = [0, 1, 2].map(|k| -0.35 * self.right[k] - 0.75 * [x, y, -1.0][k]);
        light.map(|along| along / length(light))
    }

    /// What of the triangles is seen: those that face away are not.
    pub fn surface(&self, triangles: &[Triangle]) -> Surface {
        let [width, height] = self.size;
        let mut surface = Surface {
            size: self.size,
            scale: self.scale,
            depth: vec![f64::INFINITY; width * height],
            of: vec![0; width * height],
        };
        for (k, triangle) in triangles.iter().enumerate() {
            if dot(normal(triangle), self.forward) >= 0.0 {
                continue;
            }
            let [a, b, c] = triangle.map(|corner| self.see(corner));
            let whole = (b.at[0] - a.at[0]) * (c.at[1] - a.at[1])
                - (b.at[1] - a.at[1]) * (c.at[0] - a.at[0]);
            if whole.abs() < 1e-9 {
                continue;
            }
            let pixels = |axis: usize| {
                let ends = [a.at[axis], b.at[axis], c.at[axis]];
                let low = ends.iter().copied().fold(f64::INFINITY, f64::min);
                let high = ends.iter().copied().fold(f64::NEG_INFINITY, f64::max);
                // the pixels whose middles lie between
                let end = (high + 0.5).floor().max(0.0) as usize;
                (low - 0.5).ceil().max(0.0) as usize..end.min(self.size[axis])
            };
            for y in pixels(1) {
                for x in pixels(0) {
                    let [px, py] = [x as f64 + 0.5 - a.at[0], y as f64 + 0.5 - a.at[1]];
                    let of_b = (px * (c.at[1] - a.at[1]) - py * (c.at[0] - a.at[0])) / whole;
                    let of_c = (py * (b.at[0] - a.at[0]) - px * (b.at[1] - a.at[1])) / whole;
                    if of_b < -1e-6 || of_c < -1e-6 || of_b + of_c > 1.0 + 1e-6 {
                        continue;
                    }
                    let depth = a.depth + of_b * (b.depth - a.depth) + of_c * (c.depth - a.depth);
                    let here = y * width + x;
                    if depth < surface.depth[here] {
                        surface.depth[here] = depth;
                        surface.of[here] = k as u32;
                    }
                }
            }
        }
        surface
    }

    /// The surface in flat grey with its edges dark; none where nothing is.
    pub fn shaded(&self, triangles: &[Triangle], surface: &Surface) -> Vec<Option<Colour>> {
        self.shaded_in(SURFACE, triangles, surface)
    }

    /// The same in another colour, given as it is in full light.
    pub fn shaded_in(
        &self,
        full: [f64; 3],
        triangles: &[Triangle],
        surface: &Surface,
    ) -> Vec<Option<Colour>> {
        let light = self.light();
        let [width, _] = self.size;
        let facing = |here: usize| {
            let normal = normal(&triangles[surface.of[here] as usize]);
            normal.map(|along| along / length(normal))
        };
        let is_edge = |here: usize, next: usize| {
            let (near, far) = (surface.depth[here], surface.depth[next]);
            if near.is_infinite() && far.is_infinite() {
                return false;
            }
            if near.is_infinite() || far.is_infinite() || (near - far).abs() > STEP_M {
                return true;
            }
            if surface.of[here] == surface.of[next] {
                return false;
            }
            let (a, b) = (facing(here), facing(next));
            (0..3).map(|k| (a[k] - b[k]).abs()).sum::<f64>() > TURN
        };
        (0..surface.depth.len())
            .map(|here| {
                if surface.depth[here].is_infinite() {
                    return None;
                }
                let bright = 0.45 + 0.6 * dot(facing(here), light).max(0.0);
                let colour = full.map(|part| (part * bright).round().min(255.0) as u8);
                let right = (here + 1) % width != 0 && is_edge(here, here + 1);
                let below = here + width < surface.depth.len() && is_edge(here, here + width);
                let share = if right || below { 0.6 } else { 0.0 };
                Some(between(colour, [0, 0, 0], share))
            })
            .collect()
    }

    /// The nearest of the points at each pixel, as (pixel, point), those under `least_z` left out.
    pub fn nearest(&self, points: impl Iterator<Item = Place>, least_z: f64) -> Vec<Dot> {
        let [width, height] = self.size;
        let mut nearest = vec![f64::INFINITY; width * height];
        let mut heights = vec![0.0; width * height];
        for point in points.filter(|point| point[2] >= least_z) {
            let seen = self.see(point);
            let [x, y] = seen.at;
            if x < 0.0 || y < 0.0 || x >= width as f64 || y >= height as f64 {
                continue;
            }
            let here = y as usize * width + x as usize;
            if seen.depth < nearest[here] {
                nearest[here] = seen.depth;
                heights[here] = point[2];
            }
        }
        let dots = nearest.into_iter().zip(heights).enumerate();
        dots.filter(|(_, (depth, _))| depth.is_finite())
            .map(|(here, (depth, z))| Dot {
                at: [here % width, here / width],
                depth,
                z,
            })
            .collect()
    }
}

/// The nearest point at a pixel.
pub(super) struct Dot {
    pub at: [usize; 2],
    pub depth: f64,
    pub z: f64,
}

/// How far off a model is at each pixel, and its triangle there.
pub(super) struct Surface {
    size: [usize; 2],
    scale: f64,
    depth: Vec<f64>,
    of: Vec<u32>,
}

/// Where a point is beside a model.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Stands {
    /// Over `MISSED_M` before it or beside it.
    Outside,
    AtSurface,
    Behind,
}

impl Surface {
    /// Whether this one is before the other at a pixel, counted row by row.
    pub fn is_before(&self, other: &Surface, pixel: usize) -> bool {
        self.depth[pixel] < other.depth[pixel]
    }

    pub fn is_at(&self, [x, y]: [usize; 2]) -> bool {
        self.depth[y * self.size[0] + x].is_finite()
    }

    /// Where a point stands that is seen at the pixel and is so far off.
    pub fn stands(&self, [x, y]: [usize; 2], depth: f64) -> Stands {
        let [width, height] = self.size;
        let here = self.depth[y * width + x];
        if (here - depth).abs() <= MISSED_M {
            return Stands::AtSurface;
        }
        if here < depth {
            return Stands::Behind;
        }
        // before what is behind it: outside, unless the model comes near it at its side
        let reach = (MISSED_M * self.scale).ceil() as usize;
        let mut stands = Stands::Outside;
        for row in y.saturating_sub(reach)..height.min(y + reach + 1) {
            for column in x.saturating_sub(reach)..width.min(x + reach + 1) {
                let there = self.depth[row * width + column];
                if (there - depth).abs() <= MISSED_M {
                    return Stands::AtSurface;
                }
                if there < depth {
                    stands = Stands::Behind;
                }
            }
        }
        stands
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flat(z: f64) -> [Triangle; 2] {
        let at = |x: f64, y: f64| [x, y, z];
        let (a, b, c, d) = (at(-5.0, -5.0), at(5.0, -5.0), at(5.0, 5.0), at(-5.0, 5.0));
        [[a, b, c], [a, c, d]]
    }

    #[test]
    fn up_is_up_and_the_right_is_the_right() {
        let level = Camera::new(0.0, 0.0, 10.0, [100, 100], [0.0; 3]);
        let seen = level.see([1.0, 2.0, 3.0]);
        assert_eq!((seen.at, seen.depth), ([60.0, 20.0], 2.0));
        // from +x, y runs to the right and what is at a lower x is farther
        let side = Camera::new(90.0, 0.0, 10.0, [100, 100], [0.0; 3]);
        let seen = side.see([1.0, 2.0, 3.0]);
        assert!((seen.at[0] - 70.0).abs() < 1e-9 && (seen.depth + 1.0).abs() < 1e-9);
        // from straight above
        let above = Camera::new(0.0, 90.0, 10.0, [100, 100], [0.0; 3]);
        let seen = above.see([1.0, 2.0, 3.0]);
        assert!((seen.at[1] - 30.0).abs() < 1e-9 && (seen.depth + 3.0).abs() < 1e-9);
    }

    #[test]
    fn the_nearest_surface_hides_the_other_and_one_that_faces_away_is_not_seen() {
        let above = Camera::new(0.0, 90.0, 10.0, [100, 100], [0.0; 3]);
        let mut both = flat(1.0).to_vec();
        both.extend(flat(3.0));
        let surface = above.surface(&both);
        assert!((surface.depth[50 * 100 + 50] + 3.0).abs() < 1e-9);
        let turned = flat(1.0).map(|[a, b, c]| [a, c, b]);
        assert!(!above.surface(&turned).is_at([50, 50]));
        assert!(above.shaded(&both, &surface).iter().all(Option::is_some));
    }

    #[test]
    fn a_point_is_outside_a_model_a_metre_off_it() {
        let above = Camera::new(0.0, 90.0, 5.0, [100, 100], [0.0; 3]);
        // the surface is pixels 25 to 75, at 1 m
        let surface = above.surface(&flat(1.0));
        let stands = |at: [usize; 2], z: f64| surface.stands(at, -z);
        assert_eq!(stands([50, 50], 1.5), Stands::AtSurface);
        assert_eq!(stands([50, 50], 2.5), Stands::Outside);
        assert_eq!(stands([50, 50], -0.5), Stands::Behind);
        assert_eq!(stands([78, 50], 1.0), Stands::AtSurface);
        assert_eq!(stands([85, 50], 1.0), Stands::Outside);
    }

    #[test]
    fn the_nearest_point_is_kept() {
        let above = Camera::new(0.0, 90.0, 5.0, [10, 10], [0.0; 3]);
        let points = [
            [0.1, -0.1, 2.0],
            [0.1, -0.1, 4.0],
            [0.1, -0.1, -3.0],
            [9.0, 0.0, 0.0],
        ];
        let dots = above.nearest(points.into_iter(), 0.0);
        assert_eq!(dots.len(), 1);
        assert_eq!((dots[0].z, dots[0].at), (4.0, [5, 5]));
    }
}
