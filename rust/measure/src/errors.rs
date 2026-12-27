//! A model's distance from a building's points: walls, roofs and surface.

use std::num::NonZero;

use rstar::RTree;
use rstar::primitives::{GeomWithData, Line};

use crate::chance::{Chance, sum_as_numpy};
use crate::cloud::median;
use crate::nearest::Places;
use crate::triangles::{Spread, area, away, length, normal, spread};
use crate::{CELL_M, Cloud, Mask, Triangle, WALL_BELOW_TOP_M, section, section_mask};

/// Between the heights plans are taken at.
pub const STEP_M: f64 = 3.0;
/// Lower points are street and people.
pub const LEAST_Z_M: f64 = 4.0;
pub const ERROR_CAP_M: f64 = 5.0;
pub const ROOF_BELOW_TOP_M: f64 = 0.4;
/// How far out of a plan's edge a wall point may stand.
pub const WALL_OUT_CELLS: usize = 4;
/// How far within a plan's edge a wall point may stand.
pub const WALL_IN_CELLS: usize = 6;
/// One point a cube this size.
pub const THIN_M: f64 = 0.5;
pub const MOST_POINTS: usize = 15_000;
pub const MOST_NEAR_POINTS: usize = 1_000_000;
pub const SAMPLES_PER_M2: f64 = 6.0;
pub const MOST_SAMPLES: usize = 400_000;
pub const MOST_SURFACE_SAMPLES: usize = 30_000;
pub const SURFACE_LEAST_Z_M: f64 = 5.0;
pub const SURFACE_FAR_M: f64 = 1.5;
pub const NEAREST_SAMPLES: usize = 8;

/// The ways a wall can face.
pub const SIDES: [&str; 4] = ["+x", "-x", "+y", "-y"];
/// The parts a model's height is split into for its walls' offsets.
pub const BANDS: usize = 6;

/// The lowest point a surface's distance is taken to.
const NEAR_LEAST_Z_M: f64 = 2.0;
/// A wall point under this is near.
const NEAR_M: f64 = 1.0;
/// The share of a model's height at which its sides are looked at for neighbours.
const LOW_SHARE: f64 = 0.3;
/// Shorter pieces of a section face nowhere sure.
const LEAST_PIECE_M: f64 = 0.05;
/// A wall point this far from a section's height is held to it.
const OFFSET_BAND_M: f64 = 1.0;
/// The most points of one height the offsets are taken from, near enough.
const OFFSET_POINTS: usize = 4000;
/// A point further from every wall says nothing of one.
const OFFSET_FAR_M: f64 = 3.0;
/// A face is flat when its normal is this near upright, by its height along it: 10 degrees off.
const FLAT_LEAST_UP: f64 = 0.985;
/// An offset of no more points than this is not told.
const OFFSET_FEW: usize = 40;

/// Mean distance in metres of the wall and the roof points from the model, each point's capped at
/// `ERROR_CAP_M`. None where no point measured it: an error with no points is not a good one.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Errors {
    pub wall: Option<f64>,
    pub roof: Option<f64>,
    pub wall_median: Option<f64>,
    pub roof_median: Option<f64>,
    /// The share of the wall points within 1 m, %.
    pub wall_near: Option<f64>,
    pub roof_near: Option<f64>,
    /// The share of the model's surface over `SURFACE_FAR_M` from any point, %.
    pub surface_far: Option<f64>,
}

/// Median distance of the wall points from the model's nearest wall, by the way that wall faces (as
/// `SIDES`): over 0 where the points stand outside and the model is too small. None of few points.
#[derive(Debug, Clone, PartialEq)]
pub struct SideOffsets {
    pub sides: [Option<f64>; 4],
    /// `BANDS` of them, the lowest first.
    pub bands: Vec<BandOffsets>,
    /// Whether a side stands against a neighbour for a third of its length or more: the points show
    /// such a wall from inside alone.
    pub by_neighbours: [bool; 4],
    /// Whether 2 m or more of a side stand over a metre into a neighbour's ground.
    pub over_line: [bool; 4],
}

/// The offsets of a part of a model's height.
#[derive(Debug, Clone, PartialEq)]
pub struct BandOffsets {
    pub from: f64,
    pub to: f64,
    pub sides: [Option<f64>; 4],
}

/// The points every model of a building is measured against, sorted into walls and roofs.
pub struct WallsAndRoofs<'a> {
    pub(crate) cloud: &'a Cloud,
    /// Where the plans are taken.
    pub(crate) heights: Vec<f64>,
    /// The building's plan at each height.
    pub(crate) plans: Vec<Mask>,
    /// The points on walls, in the survey's order.
    on_wall: Vec<[f64; 3]>,
    pub(crate) wall: Vec<[f64; 3]>,
    pub(crate) roof: Vec<[f64; 3]>,
    near: Places,
}

impl<'a> WallsAndRoofs<'a> {
    pub fn of(cloud: &'a Cloud) -> Self {
        let first = LEAST_Z_M + 0.5;
        let top = cloud.top.max(LEAST_Z_M) + STEP_M / 2.0;
        let count = ((top - first) / STEP_M).ceil() as usize;
        let heights: Vec<f64> = (0..count).map(|k| first + k as f64 * STEP_M).collect();
        let plans: Vec<Mask> = heights.iter().map(|z| cloud.plan(*z)).collect();
        let edges: Vec<Mask> = plans.iter().map(edge).collect();

        let xyz = &cloud.points.xyz;
        let (mut on_wall, mut on_roof) = (Vec::new(), Vec::new());
        for (i, at) in xyz.iter().enumerate() {
            let [x, y, z] = *at;
            if !(cloud.counted(i) && z > LEAST_Z_M) {
                continue;
            }
            let cell = cloud.grid.index([x, y]);
            let top = cloud.heights[cell];
            if top <= LEAST_Z_M {
                continue;
            }
            if cloud.on_wall[i] {
                // the last height within half a step: one half way between two goes to the upper
                let step = ((z - first + STEP_M / 2.0) / STEP_M) as usize;
                let step = step.min(count - 1);
                if z <= heights[step] + STEP_M / 2.0 && edges[step].cells[cell] {
                    on_wall.push(*at);
                }
            } else if top - z < ROOF_BELOW_TOP_M {
                on_roof.push(*at);
            }
        }

        // drawn from in this order
        let mut chance = Chance::new();
        let wall = thinned(&on_wall, &mut chance);
        let roof = thinned(&on_roof, &mut chance);
        let near = (0..xyz.len()).filter(|i| cloud.inside[*i]);
        let near = near.map(|i| xyz[i]);
        let near = near.filter(|at| at[2] > NEAR_LEAST_Z_M).collect();
        let near = Places::of(&chance.at_most(near, MOST_NEAR_POINTS));
        WallsAndRoofs {
            cloud,
            heights,
            plans,
            on_wall,
            wall,
            roof,
            near,
        }
    }

    pub fn errors(&self, triangles: &[Triangle]) -> Errors {
        let mut chance = Chance::new();
        let sized: Vec<Triangle> = triangles
            .iter()
            .filter(|triangle| area(triangle) > 1e-6)
            .copied()
            .collect();
        if sized.is_empty() {
            return Errors {
                wall: None,
                roof: None,
                wall_median: None,
                roof_median: None,
                wall_near: None,
                roof_near: None,
                surface_far: None,
            };
        }
        let areas: Vec<f64> = sized.iter().map(area).collect();
        let count = (sum_as_numpy(&areas) * SAMPLES_PER_M2) as usize;
        let count = count.clamp(NEAREST_SAMPLES, MOST_SAMPLES);
        let Spread { places, of } = spread(&sized, &areas, count, &mut chance);
        let samples = Places::of(&places);
        // the least over the triangles of the nearest samples, not the nearest triangle of all: that
        // would give smaller numbers than the scores that are kept
        let few = NonZero::new(NEAREST_SAMPLES).expect("over 0");
        let from_model = |at: &[f64; 3]| {
            samples
                .nearest(at, few)
                .map(|sample| away(*at, &sized[of[sample] as usize]))
                .fold(f64::INFINITY, f64::min)
        };
        let wall: Vec<f64> = self.wall.iter().map(from_model).collect();
        let roof: Vec<f64> = self.roof.iter().map(from_model).collect();

        let surface: Vec<[f64; 3]> = places
            .into_iter()
            .filter(|at| at[2] > SURFACE_LEAST_Z_M)
            .collect();
        let surface = chance.at_most(surface, MOST_SURFACE_SAMPLES);
        let far: Vec<f64> = surface.iter().map(|at| self.near.away(at)).collect();
        Errors {
            wall: capped_mean(&wall),
            roof: capped_mean(&roof),
            wall_near: share(&wall, |away| away < NEAR_M),
            roof_near: share(&roof, |away| away < NEAR_M),
            wall_median: median(wall),
            roof_median: median(roof),
            surface_far: share(&far, |away| away > SURFACE_FAR_M),
        }
    }

    /// A point nearer to a flat face of the model than to its walls is left out: beside a parapet or
    /// a higher wall, a terrace's own points, and those of what stands on it, are under the tops
    /// about them as a wall's are. A point more than `WALL_BELOW_TOP_M` under the lowest corner
    /// of the face stays, as each point of a wall with a level roof and no parapet is: on a low
    /// building it may be nearer to the roof than to the model's wall.
    pub fn side_offsets(&self, triangles: &[Triangle]) -> SideOffsets {
        let corners = triangles.iter().flatten();
        let top = corners.map(|corner| corner[2]).fold(0.0, f64::max);
        let (low, high) = (self.heights[0], top.max(6.0));
        let bound = |k: usize| low + (high - low) * k as f64 / BANDS as f64;
        // a wall point is by one height at most
        let mut by_height = vec![Vec::new(); self.heights.len()];
        for [x, y, z] in self.on_wall.iter().copied() {
            let step = ((z - low) / STEP_M).round().max(0.0) as usize;
            if let Some(height) = self.heights.get(step)
                && (z - height).abs() < OFFSET_BAND_M
            {
                by_height[step].push([x, y, z]);
            }
        }

        let flats = Flats::of(triangles);
        let mut found = vec![[const { Vec::new() }; 4]; BANDS];
        for (z, points) in self.heights.iter().zip(by_height) {
            if *z >= top {
                break;
            }
            let pieces = section(triangles, *z)
                .into_iter()
                .filter(|[a, b]| (b[0] - a[0]).hypot(b[1] - a[1]) > LEAST_PIECE_M)
                .zip(0..)
                .map(|([a, b], place)| GeomWithData::new(Line::new(a, b), place))
                .collect();
            let walls = RTree::bulk_load(pieces);
            let band = (1..BANDS).filter(|k| bound(*k) <= *z).count();
            let flats = flats.about(*z, OFFSET_BAND_M + OFFSET_FAR_M);
            for at in points.iter().step_by((points.len() / OFFSET_POINTS).max(1)) {
                let plan = [at[0], at[1]];
                // two walls are as near off their corner: the first of the section is taken
                let near = walls.nearest_neighbors(&plan).into_iter();
                let Some(wall) = near.min_by_key(|wall: &&GeomWithData<_, u32>| wall.data) else {
                    break;
                };
                let (offset, side) = offset(wall.geom(), plan);
                if offset.abs() < OFFSET_FAR_M && !flats.have_nearer(at, offset.abs()) {
                    found[band][side].push(offset);
                }
            }
        }
        let told = |offsets: Vec<f64>| {
            let enough = offsets.len() > OFFSET_FEW;
            enough.then(|| median(offsets)).flatten()
        };
        let (by_neighbours, over_line) = self.sides_by_neighbours(triangles, top);
        SideOffsets {
            sides: [0, 1, 2, 3].map(|side| {
                let bands = found.iter().flat_map(|band| &band[side]);
                told(bands.copied().collect())
            }),
            bands: found
                .into_iter()
                .enumerate()
                .map(|(k, sides)| BandOffsets {
                    from: bound(k),
                    to: bound(k + 1),
                    sides: sides.map(told),
                })
                .collect(),
            by_neighbours,
            over_line,
        }
    }

    /// Which sides stand against a neighbour, and which have a wall whose outer face is well into its
    /// ground.
    fn sides_by_neighbours(&self, triangles: &[Triangle], top: f64) -> ([bool; 4], [bool; 4]) {
        const PAST_M: [f64; 2] = [0.5, 1.0];
        const OVER_M: f64 = 1.0;
        const LEAST_OVER_M: f64 = 2.0;
        const LEAST_SHARE: f64 = 1.0 / 3.0;
        let Cloud {
            grid,
            neighbours,
            mask,
            ..
        } = self.cloud;
        let z = (top * LOW_SHARE).max(self.heights[0]);
        let model = section_mask(grid, triangles, z);
        let (mut long, mut by, mut over) = ([0.0; 4], [0.0; 4], [0.0; 4]);
        for [from, to] in section(triangles, z) {
            let along = [to[0] - from[0], to[1] - from[1]];
            let length = along[0].hypot(along[1]);
            if length <= LEAST_PIECE_M {
                continue;
            }
            // the solid is on the left
            let out = [along[1] / length, -along[0] / length];
            let side = side_of(out);
            let steps = length.ceil() as usize;
            for k in 0..steps {
                let share = (k as f64 + 0.5) / steps as f64;
                let cell = |past: f64| {
                    let at = [0, 1].map(|k| from[k] + share * along[k] + past * out[k]);
                    grid.holds(at).then(|| grid.index(at))
                };
                let is_theirs = |past: f64| cell(past).is_some_and(|cell| neighbours.cells[cell]);
                // how far off the building's own ground is, out of the wall or into it
                let to_own = |way: f64| {
                    let cells = (0..)
                        .map(|k| f64::from(k) * CELL_M)
                        .map_while(|past| Some((past, cell(way * past)?)));
                    let mut own = cells.filter(|(_, cell)| mask.cells[*cell]);
                    own.next().map_or(f64::INFINITY, |(past, _)| past)
                };
                let is_by = PAST_M.into_iter().any(is_theirs);
                // A wall thinner than that has none of the model there, so it goes by where its own
                // face stands. Its inner face stands as far over: the building's ground is before it.
                let is_thick = || cell(-OVER_M).is_some_and(|cell| model.cells[cell]);
                let is_outer = || is_theirs(0.0) && to_own(-1.0) < to_own(1.0);
                let is_over = is_theirs(-OVER_M) && (is_thick() || is_outer());
                let step = length / steps as f64;
                long[side] += step;
                by[side] += f64::from(is_by) * step;
                over[side] += f64::from(is_over) * step;
            }
        }
        (
            [0, 1, 2, 3].map(|side| by[side] > 0.0 && by[side] >= LEAST_SHARE * long[side]),
            over.map(|over| over >= LEAST_OVER_M),
        )
    }
}

/// The flat faces of a model, each with its least and its most along every axis.
struct Flats<'a>(Vec<(&'a Triangle, [[f64; 2]; 3])>);

impl<'a> Flats<'a> {
    fn of(triangles: &'a [Triangle]) -> Self {
        let is_flat = |triangle: &&Triangle| {
            let normal = normal(triangle);
            normal[2].abs() > FLAT_LEAST_UP * length(normal)
        };
        let bounds = |triangle: &Triangle| {
            [0, 1, 2].map(|k| {
                let along = triangle.map(|corner| corner[k]);
                [
                    along.into_iter().fold(f64::INFINITY, f64::min),
                    along.into_iter().fold(f64::NEG_INFINITY, f64::max),
                ]
            })
        };
        let flat = triangles.iter().filter(is_flat);
        Flats(flat.map(|triangle| (triangle, bounds(triangle))).collect())
    }

    /// Those that come within `reach` of the height.
    fn about(&self, z: f64, reach: f64) -> Flats<'a> {
        let is_about =
            |(_, [.., [low, high]]): &&(_, [[f64; 2]; 3])| low - reach < z && z < high + reach;
        Flats(self.0.iter().filter(is_about).copied().collect())
    }

    /// Whether one is less than `than` metres from the point, and at most `WALL_BELOW_TOP_M` from
    /// it where the point is under its lowest corner.
    fn have_nearer(&self, at: &[f64; 3], than: f64) -> bool {
        self.0.iter().any(|(triangle, bounds)| {
            let is_under = bounds[2][0] > at[2];
            let than = if is_under {
                than.min(WALL_BELOW_TOP_M)
            } else {
                than
            };
            let is_by = |k: usize| bounds[k][0] - than < at[k] && at[k] < bounds[k][1] + than;
            (0..3).all(is_by) && away(*at, triangle) < than
        })
    }
}

/// Which of `SIDES` a wall that faces so is on.
fn side_of(out: [f64; 2]) -> usize {
    if out[0].abs() >= out[1].abs() {
        usize::from(out[0] <= 0.0)
    } else {
        2 + usize::from(out[1] <= 0.0)
    }
}

/// The cells by a plan's edge.
fn edge(plan: &Mask) -> Mask {
    let mut edge = plan.grown(WALL_OUT_CELLS);
    let within = plan.shrunk(WALL_IN_CELLS);
    for (cell, within) in edge.cells.iter_mut().zip(within.cells) {
        *cell &= !within;
    }
    edge
}

/// The point's distance from the wall, over 0 outside it, and which of `SIDES` the wall faces.
fn offset(wall: &Line<[f64; 2]>, at: [f64; 2]) -> (f64, usize) {
    let Line { from, to } = wall;
    let long = (to[0] - from[0]).hypot(to[1] - from[1]);
    // the solid is on the left
    let out = [(to[1] - from[1]) / long, (from[0] - to[0]) / long];
    let nearest = wall.nearest_point(&at);
    let away = (at[0] - nearest[0]).hypot(at[1] - nearest[1]);
    let outward = (at[0] - from[0]) * out[0] + (at[1] - from[1]) * out[1];
    let sign = if outward == 0.0 {
        0.0
    } else {
        outward.signum()
    };
    (away * sign, side_of(out))
}

/// The first point in each cube of `THIN_M`, so that a wall flown over twice does not count twice.
fn thinned(points: &[[f64; 3]], chance: &mut Chance) -> Vec<[f64; 3]> {
    let cube = |at: &[f64; 3]| at.map(|along| (along / THIN_M).floor() as i32);
    let mut cubes: Vec<([i32; 3], u32)> = points.iter().map(cube).zip(0..).collect();
    cubes.sort_unstable();
    cubes.dedup_by_key(|(cube, _)| *cube);
    let first = cubes.into_iter().map(|(_, first)| first).collect();
    let chosen = chance.at_most(first, MOST_POINTS).into_iter();
    chosen.map(|i| points[i as usize]).collect()
}

fn capped_mean(away: &[f64]) -> Option<f64> {
    let sum: f64 = away.iter().map(|away| away.min(ERROR_CAP_M)).sum();
    (!away.is_empty()).then(|| sum / away.len() as f64)
}

/// The share of the distances for which it holds, %; none of no distances.
fn share(away: &[f64], holds: impl Fn(f64) -> bool) -> Option<f64> {
    let count = away.iter().filter(|away| holds(**away)).count();
    (!away.is_empty()).then(|| 100.0 * count as f64 / away.len() as f64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_point_is_kept_of_each_cube_and_it_is_the_first() {
        let points = [
            [0.6, 0.1, 0.1],
            [0.2, 0.1, 0.1],
            [0.1, 0.1, 0.1],
            [-0.1, 0.0, 0.0],
        ];
        let kept = thinned(&points, &mut Chance::new());
        let kept: Vec<f64> = kept.iter().map(|at| at[0]).collect();
        assert_eq!(kept, [-0.1, 0.2, 0.6]);
    }

    #[test]
    fn a_point_is_outside_on_the_right_of_a_wall() {
        // the solid is on the left of a wall that runs up: it faces +x
        let wall = Line::new([1.0, 0.0], [1.0, 5.0]);
        assert_eq!(offset(&wall, [1.5, 2.0]), (0.5, 0));
        assert_eq!(offset(&wall, [0.0, 2.0]), (-1.0, 0));
        let sides = [
            ([1.0, 5.0], [1.0, 0.0], 1),
            ([5.0, 0.0], [0.0, 0.0], 2),
            ([0.0, 0.0], [5.0, 0.0], 3),
        ];
        for (from, to, side) in sides {
            assert_eq!(offset(&Line::new(from, to), [9.0, 9.0]).1, side);
        }
    }
}
