//! A model's distance from a building's points: walls, roofs and surface.

use std::num::NonZero;

use crate::chance::{Chance, sum_as_numpy};
use crate::cloud::median;
use crate::nearest::Places;
use crate::triangles::{Spread, area, away, spread};
use crate::walls::walls;
use crate::{CELL_M, Cloud, Mask, Reading, Triangle, Unseen, Wall, section, section_mask};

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

/// The lowest point a surface's distance is taken to.
const NEAR_LEAST_Z_M: f64 = 2.0;
/// A wall point under this is near.
const NEAR_M: f64 = 1.0;
/// The share of a model's height at which its sides are looked at for neighbours.
const LOW_SHARE: f64 = 0.3;
/// Shorter pieces of a section face nowhere sure.
const LEAST_PIECE_M: f64 = 0.05;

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

/// Where the model's walls stand by the points.
#[derive(Debug, Clone, PartialEq)]
pub struct SideOffsets {
    /// The largest first.
    pub walls: Vec<Wall>,
    /// Whether 2 m or more of a side (as `SIDES`) stand over a metre into a neighbour's ground.
    pub over_line: [bool; 4],
}

impl SideOffsets {
    /// The wall that a side's number is of: of those whose line was found, the one at half their
    /// area from the furthest in to the furthest out. None where none was.
    pub fn of_side(&self, side: usize) -> Option<(f64, &Wall)> {
        let on_side = self.walls.iter().filter(|wall| wall.side == side);
        let seen = on_side.filter_map(|wall| match wall.reading {
            Reading::At(off) => Some((off, wall)),
            _ => None,
        });
        let mut seen: Vec<(f64, &Wall)> = seen.collect();
        seen.sort_by(|a, b| a.0.total_cmp(&b.0));
        let all: f64 = seen.iter().map(|(_, wall)| wall.area_m2).sum();
        let mut so_far = 0.0;
        seen.into_iter().find(|(_, wall)| {
            so_far += wall.area_m2;
            so_far >= all / 2.0
        })
    }

    /// How far in the largest wall of a side stands under an eave that is drawn right.
    pub fn under_eave(&self, side: usize) -> Option<f64> {
        let mut on_side = self.walls.iter().filter(|wall| wall.side == side);
        on_side.find_map(|wall| match wall.reading {
            Reading::UnderEave(off) => Some(off),
            _ => None,
        })
    }

    /// The walls of a side that were looked for, and those of them that have no line.
    pub fn looked_for(&self, side: usize) -> [Vec<&Wall>; 2] {
        let on_side = self.walls.iter().filter(|wall| wall.side == side);
        let is_looked_for = |wall: &&Wall| wall.reading != Reading::Unseen(Unseen::NoWall);
        let all: Vec<&Wall> = on_side.filter(is_looked_for).collect();
        let has_none = |wall: &&Wall| wall.reading == Reading::Unseen(Unseen::NoLine);
        let without = all.iter().copied().filter(has_none).collect();
        [all, without]
    }
}

/// The points every model of a building is measured against, sorted into walls and roofs.
pub struct WallsAndRoofs<'a> {
    pub(crate) cloud: &'a Cloud,
    /// Where the plans are taken.
    pub(crate) heights: Vec<f64>,
    /// The building's plan at each height.
    pub(crate) plans: Vec<Mask>,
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

    /// Where the walls stand. The model says which walls are looked for, from where to where, and the
    /// points within a metre of each say where it stands.
    pub fn side_offsets(&self, triangles: &[Triangle]) -> SideOffsets {
        SideOffsets {
            walls: walls(self.cloud, triangles),
            over_line: self.sides_over_the_line(triangles),
        }
    }

    /// Which sides have a wall whose outer face is well into a neighbour's ground.
    fn sides_over_the_line(&self, triangles: &[Triangle]) -> [bool; 4] {
        const OVER_M: f64 = 1.0;
        const LEAST_OVER_M: f64 = 2.0;
        let Cloud {
            grid,
            neighbours,
            mask,
            ..
        } = self.cloud;
        let corners = triangles.iter().flatten();
        let top = corners.map(|corner| corner[2]).fold(0.0, f64::max);
        let z = (top * LOW_SHARE).max(self.heights[0]);
        let model = section_mask(grid, triangles, z);
        let mut over = [0.0; 4];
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
                // A wall thinner than that has none of the model there, so it goes by where its own
                // face stands. Its inner face stands as far over: the building's ground is before it.
                let is_thick = || cell(-OVER_M).is_some_and(|cell| model.cells[cell]);
                let is_outer = || is_theirs(0.0) && to_own(-1.0) < to_own(1.0);
                let is_over = is_theirs(-OVER_M) && (is_thick() || is_outer());
                over[side] += f64::from(is_over) * length / steps as f64;
            }
        }
        over.map(|over| over >= LEAST_OVER_M)
    }
}

/// Which of `SIDES` a wall that faces so is on.
pub(crate) fn side_of(out: [f64; 2]) -> usize {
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
    fn a_side_is_named_by_the_way_it_faces() {
        let ways = [[1.0, 0.0], [-0.8, 0.6], [0.6, 0.8], [0.0, -1.0]];
        assert_eq!(ways.map(side_of), [0, 1, 2, 3]);
    }
}
