//! How well the points bear out a model's walls that stand past the footprint.

use std::collections::BTreeMap;

use crate::chance::{Chance, sum_as_numpy};
use crate::cloud::{about, chosen};
use crate::errors::{LEAST_Z_M, MOST_SAMPLES, SAMPLES_PER_M2};
use crate::nearest::Places;
use crate::triangles::{length, normal, spread};
use crate::{CELL_M, Grid, Ground, Points, Site, Triangle, WALL_BELOW_TOP_M, not_stray};

/// A wall this far past the footprint has to have points by it.
pub const PAST_LEAST_M: f64 = 1.0;
/// The plan cells those walls are split into.
pub const PAST_CELL_M: f64 = 1.0;
/// The heights those walls are split into.
pub const PAST_BAND_M: f64 = 10.0;
pub const PAST_LEAST_SAMPLES: usize = 1000;
/// A wall with no point this near was not seen there.
pub const SILENT_M: f64 = 1.0;
/// Cells about a point: past `HOLE_M`, so a drop to ground with no points shows.
pub const STEP_WINDOW: usize = 11;
/// A point with a drop of this beside it is at a wall's top edge.
pub const BRINK_DROP_M: f64 = 2.0;
/// A point with none over it for this far, but the roof's own, is on a roof.
pub const ROOF_CLEAR_M: f64 = 10.0;
/// A roof's points are this near one height, a parapet's with them.
pub const ROOF_LEVEL_M: f64 = 1.0;
/// A roof has a point this near every place on it.
pub const ROOF_GAP_M: f64 = 0.35;
/// How far past the footprint a roof may run and still be taken for the building's own. The blind
/// walls of the towers here run 1.0 to 1.2 m, and the next real run is 1.9 m. So the limit is safe
/// on today's buildings; it does not say how far the map is off, which nobody has measured.
pub const ROOF_PAST_M: f64 = 1.5;
/// A neighbour's wall that goes on up has a point in each step of this.
pub const RISE_STEP_M: f64 = 2.0;
/// The upward part of a wall's normal is at most this: about 45 degrees.
pub const WALL_LEAN: f64 = 0.7;

/// How far off a point is taken to be where there is none.
const REACH_M: f64 = 12.0;

/// How well the points bear out a model's walls that stand past the footprint.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Support {
    /// Mean distance to a point, each metre of wall taken where it is best seen.
    pub away_m: f64,
    /// The share of those walls, 0 to 1, with no point within `SILENT_M`.
    pub silent: f64,
}

/// A metre of plan with a wall over it.
struct Cell {
    /// How far the points are from the wall where they are nearest.
    best: f64,
    /// The highest sample of the wall.
    top: [f64; 3],
    samples: usize,
}

/// The support of the model's walls that stand over `PAST_LEAST_M` past the footprint, over
/// `LEAST_Z_M` up as in the errors; none when it has no such wall.
///
/// `all` are the points near, noise and all, for a true wall can stand on ground mapped as a
/// neighbour's, and the survey takes some cornices for noise. Only points by a step in the heights
/// count: a wall drawn through a neighbour's block has that block's roof on both sides of it, and no
/// step.
///
/// A beam often reaches only the top of a wall in a narrow court. So each `PAST_CELL_M` of plan is
/// taken at the `PAST_BAND_M` of height where the points are nearest: an invented wall has none at
/// any height. Of glass and thin screens the beams give the top edge alone, so a cell whose top has a
/// brink within `SILENT_M` is taken there. A blind wall against a taller neighbour has no brink: its
/// cell is taken at the roof that runs out to it (`Hidden`). `silent` says how much of the walls no
/// point bears out.
pub fn past_support(all: &Points, site: &Site, triangles: &[Triangle]) -> Option<Support> {
    let samples = past_walls(&site.footprint, triangles);
    if samples.is_empty() {
        return None;
    }
    let kept = not_stray(&all.xyz);
    // room for them all at once: a list that grows takes up to three times its size
    let mut points = Vec::with_capacity(all.xyz.len());
    points.extend(chosen(&all.xyz, &kept));
    // one tree after the other: a large building has millions of points in each
    let steps = Steps::of(&points);
    let by_wall = steps.by_wall();

    let mut bands: BTreeMap<[i32; 3], (f64, usize)> = BTreeMap::new();
    let mut cells: BTreeMap<[i32; 2], Cell> = BTreeMap::new();
    let mut silent = 0;
    for at in &samples {
        let away = by_wall.away(at).min(REACH_M);
        silent += usize::from(away > SILENT_M);
        let [x, y] = [at[0], at[1]].map(|along| (along / PAST_CELL_M).floor() as i32);
        let band = bands
            .entry([x, y, (at[2] / PAST_BAND_M).floor() as i32])
            .or_default();
        *band = (band.0 + away, band.1 + 1);
        let cell = cells.entry([x, y]).or_insert(Cell {
            best: f64::INFINITY,
            top: *at,
            samples: 0,
        });
        cell.samples += 1;
        if at[2] >= cell.top[2] {
            cell.top = *at;
        }
    }
    drop(by_wall);
    for ([x, y, _], (sum, count)) in bands {
        let cell = cells.get_mut(&[x, y]).expect("a band is over its cell");
        cell.best = cell.best.min(sum / count as f64);
    }

    let brink = steps.brink();
    let hidden = Hidden::of(&points, site, cells.values().map(|cell| &cell.top));
    let mut sum = 0.0;
    for cell in cells.values() {
        let at_top = brink.away(&cell.top);
        let at_top = if at_top <= SILENT_M { at_top } else { REACH_M };
        let at_roof = hidden.as_ref().and_then(|hidden| hidden.away(&cell.top));
        let best = cell.best.min(at_top).min(at_roof.unwrap_or(REACH_M));
        sum += best * cell.samples as f64;
    }
    Some(Support {
        away_m: sum / samples.len() as f64,
        silent: silent as f64 / samples.len() as f64,
    })
}

/// The points, and the heights about each cell of a grid over them.
struct Steps<'a> {
    points: &'a [[f64; 3]],
    grid: Grid,
    highest: Vec<f64>,
    lowest: Vec<f64>,
}

impl<'a> Steps<'a> {
    fn of(points: &'a [[f64; 3]]) -> Steps<'a> {
        let grid = Grid::over(bounds(points).unwrap_or_default());
        let heights = grid.heights(points);
        Steps {
            points,
            highest: about(&heights, grid.columns, STEP_WINDOW, f64::max),
            lowest: about(&heights, grid.columns, STEP_WINDOW, f64::min),
            grid,
        }
    }

    /// The points over `LEAST_Z_M` with a step beside them, up or down.
    fn by_wall(&self) -> Places {
        self.over_least(|cell, z| {
            self.is_brink(cell, z) || self.highest[cell] - z > WALL_BELOW_TOP_M
        })
    }

    /// Those with the step down.
    fn brink(&self) -> Places {
        self.over_least(|cell, z| self.is_brink(cell, z))
    }

    fn is_brink(&self, cell: usize, z: f64) -> bool {
        z - self.lowest[cell] > BRINK_DROP_M
    }

    fn over_least(&self, holds: impl Fn(usize, f64) -> bool) -> Places {
        let holds = |[x, y, z]: &[f64; 3]| *z > LEAST_Z_M && holds(self.grid.index([*x, *y]), *z);
        let mut chosen = Vec::with_capacity(self.points.iter().filter(|at| holds(at)).count());
        chosen.extend(self.points.iter().copied().filter(holds));
        Places::of(&chosen)
    }
}

/// x0, y0, x1, y1 of the points; none of no points.
fn bounds(points: &[[f64; 3]]) -> Option<[f64; 4]> {
    let [x, y, _] = *points.first()?;
    let wider = |b: [f64; 4], at: &[f64; 3]| {
        let [x, y, _] = *at;
        [b[0].min(x), b[1].min(y), b[2].max(x), b[3].max(y)]
    };
    Some(points.iter().fold([x, y, x, y], wider))
}

/// What shows that a wall stands hidden against a taller neighbour.
///
/// Two things have to. The neighbour's wall goes on up from the edge: points on its ground, within
/// `SILENT_M`, in every step of the `ROOF_CLEAR_M` above. And the building's own roof, at the edge's
/// height, runs from the footprint all the way out to it without a gap: a roof ends where a taller
/// wall stands, so its own wall is there, between the two. The points do not say whose roof it is,
/// and a neighbour's terrace may be level with it, with a tower behind. The terrace may be missing
/// from the map, too. So the run may go no further than `ROOF_PAST_M` past the footprint, whoever the
/// ground is mapped to.
struct Hidden<'a> {
    footprint: &'a Ground,
    /// The neighbours' ground outside the footprint.
    theirs: Ground,
    stacks: Stacks,
}

impl<'a> Hidden<'a> {
    /// None when no such wall can be: no neighbour, or none of the walls' tops near the footprint.
    fn of<'b>(
        points: &[[f64; 3]],
        site: &'a Site,
        mut tops: impl Iterator<Item = &'b [f64; 3]>,
    ) -> Option<Hidden<'a>> {
        let footprint = &site.footprint;
        let theirs = site
            .neighbours
            .iter()
            .fold(Ground::from_rings(&[]), |all, one| all.union(&one.ground))
            .less(footprint);
        let near = |at: &[f64; 3]| footprint.distance([at[0], at[1]]) <= ROOF_PAST_M;
        if theirs.is_empty() || !tops.any(near) {
            return None;
        }
        Some(Hidden {
            footprint,
            theirs,
            stacks: Stacks::of(points)?,
        })
    }

    /// How far the nearest point of its roof is from a place at a wall's top edge; none where the
    /// wall is not hidden.
    fn away(&self, top: &[f64; 3]) -> Option<f64> {
        let [x, y, z] = *top;
        let on = self.footprint.nearest([x, y])?;
        let way = [on[0] - x, on[1] - y];
        let long = way[0].hypot(way[1]);
        if long > ROOF_PAST_M {
            return None;
        }

        let mut steps = [false; (ROOF_CLEAR_M / RISE_STEP_M) as usize];
        for (at, _) in self.stacks.within([x, y], SILENT_M) {
            let over = at[2] - z;
            if over > 0.0 && over < ROOF_CLEAR_M {
                let step = &mut steps[(over / RISE_STEP_M) as usize];
                *step = *step || self.theirs.contains([at[0], at[1]]);
            }
        }
        if !steps.iter().all(|step| *step) {
            return None;
        }

        // the places from the edge to the footprint, `CELL_M` apart at most
        let count = (long / CELL_M).ceil().max(1.0) as usize;
        let mut nearest = None;
        for k in 0..=count {
            let share = k as f64 / count as f64;
            let place = [x + share * way[0], y + share * way[1]];
            let level = self
                .stacks
                .within(place, ROOF_GAP_M)
                .filter(|(at, open)| *open && (at[2] - z).abs() <= ROOF_LEVEL_M)
                .map(|(at, _)| length([at[0] - x, at[1] - y, at[2] - z]))
                .reduce(f64::min)?;
            nearest = nearest.or(Some(level));
        }
        nearest
    }
}

/// Points in stacks, one over each plan cell of `CELL_M`, the lowest first.
struct Stacks {
    /// The first cell's place along each axis, in cells.
    first: [i64; 2],
    columns: usize,
    rows: usize,
    /// Where each cell's points begin, and the end of the last's.
    starts: Vec<u32>,
    points: Vec<[f64; 3]>,
}

impl Stacks {
    fn of(points: &[[f64; 3]]) -> Option<Stacks> {
        let bounds = bounds(points)?;
        let place = |along: f64| (along / CELL_M).floor() as i64;
        let [x0, y0, x1, y1] = bounds.map(place);
        let columns = (x1 - x0 + 1) as usize;
        let rows = (y1 - y0 + 1) as usize;
        let cell = |at: &[f64; 3]| {
            let row = (place(at[1]) - y0) as usize;
            row * columns + (place(at[0]) - x0) as usize
        };
        let mut starts = vec![0u32; rows * columns + 1];
        for at in points {
            starts[cell(at) + 1] += 1;
        }
        for k in 1..starts.len() {
            starts[k] += starts[k - 1];
        }
        let mut next = starts.clone();
        let mut stacked = vec![[0.0; 3]; points.len()];
        for at in points {
            let next = &mut next[cell(at)];
            stacked[*next as usize] = *at;
            *next += 1;
        }
        for ends in starts.array_windows::<2>() {
            let [from, to] = ends.map(|end| end as usize);
            stacked[from..to].sort_unstable_by(|a, b| a[2].total_cmp(&b[2]));
        }
        Some(Stacks {
            first: [x0, y0],
            columns,
            rows,
            starts,
            points: stacked,
        })
    }

    /// The points at most so far from the place in plan, and whether each has none of its stack from
    /// `ROOF_LEVEL_M` to `ROOF_CLEAR_M` over it.
    fn within(&self, at: [f64; 2], metres: f64) -> impl Iterator<Item = ([f64; 3], bool)> {
        let cells = |axis: usize, count: usize| {
            let cell = |along: f64| {
                let place = (along / CELL_M).floor() as i64 - self.first[axis];
                place.clamp(0, count as i64) as usize
            };
            cell(at[axis] - metres)..(cell(at[axis] + metres) + 1).min(count)
        };
        let (rows, columns) = (cells(1, self.rows), cells(0, self.columns));
        let stacks = rows.flat_map(move |row| {
            columns.clone().map(move |column| {
                let cell = row * self.columns + column;
                &self.points[self.starts[cell] as usize..self.starts[cell + 1] as usize]
            })
        });
        let near = move |point: &[f64; 3]| {
            let (x, y) = (point[0] - at[0], point[1] - at[1]);
            x * x + y * y <= metres * metres
        };
        stacks.flat_map(move |stack| {
            let points = stack.iter().copied();
            points.filter(near).map(|point| {
                let clear = point[2] + ROOF_LEVEL_M;
                let above = stack.partition_point(|other| other[2] <= clear);
                let above = stack.get(above).map(|other| other[2]);
                let open = above.is_none_or(|z| z > point[2] + ROOF_CLEAR_M);
                (point, open)
            })
        })
    }
}

/// Places spread evenly over the walls past the footprint: `PAST_LEAST_SAMPLES` or more, unless the
/// walls that reach past it need over `MOST_SAMPLES` for that.
fn past_walls(footprint: &Ground, triangles: &[Triangle]) -> Vec<[f64; 3]> {
    // a little less than the reach, as a buffer's round corners are drawn inside the true ones
    let within = footprint.buffer(0.98 * PAST_LEAST_M);
    let (walls, areas): (Vec<Triangle>, Vec<f64>) = triangles
        .iter()
        .filter_map(|triangle| {
            let normal = normal(triangle);
            let size = length(normal);
            let is_wall = size > 2e-6 && normal[2].abs() <= WALL_LEAN * size;
            let past = is_wall && !within.covers(triangle.map(|[x, y, _]| [x, y]));
            past.then_some((*triangle, size / 2.0))
        })
        .unzip();
    if walls.is_empty() {
        return vec![];
    }
    let count = (sum_as_numpy(&areas) * SAMPLES_PER_M2) as usize;
    let mut count = count.clamp(PAST_LEAST_SAMPLES, MOST_SAMPLES);
    loop {
        let mut samples = spread(&walls, &areas, count, &mut Chance::new()).places;
        samples.retain(|[x, y, z]| *z > LEAST_Z_M && footprint.distance([*x, *y]) > PAST_LEAST_M);
        if samples.len() >= PAST_LEAST_SAMPLES || count == MOST_SAMPLES {
            return samples;
        }
        count = (4 * count).min(MOST_SAMPLES);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(half: f64) -> Vec<[f64; 2]> {
        vec![[-half, -half], [half, -half], [half, half], [-half, half]]
    }

    #[test]
    fn a_narrow_strip_past_the_footprint_has_samples_of_its_own() {
        // walls 0.72 m out: only the last 3 cm of each is over a metre past
        let ring = square(10.72);
        let mut walls: Vec<Triangle> = Vec::new();
        for k in 0..4 {
            let ([ax, ay], [bx, by]) = (ring[k], ring[(k + 1) % 4]);
            walls.push([[ax, ay, 0.0], [bx, by, 0.0], [bx, by, 50.0]]);
            walls.push([[ax, ay, 0.0], [bx, by, 50.0], [ax, ay, 50.0]]);
        }
        let samples = past_walls(&Ground::from_rings(&[square(10.0)]), &walls);
        assert!(samples.len() > 100, "{}", samples.len());
        assert!(
            samples
                .iter()
                .all(|at| at[0].abs() > 10.69 && at[1].abs() > 10.69)
        );
    }

    #[test]
    fn a_stack_gives_the_points_near_a_place_and_which_are_open_above() {
        let points = [
            [0.1, 0.1, 5.0],
            [0.2, 0.2, 5.9],
            [0.1, 0.2, 9.0],
            [0.1, 0.1, 30.0],
            [0.3, 0.1, 5.0],
            [-3.0, 2.0, 5.0],
        ];
        let stacks = Stacks::of(&points).unwrap();
        let mut near: Vec<(i32, bool)> = stacks
            .within([0.1, 0.1], 0.25)
            .map(|(at, open)| ((at[2] * 10.0).round() as i32, open))
            .collect();
        near.sort_unstable();
        // 5 and 5.9 have 9 above them, 9 has none for 10 m; the cell beside has nothing above
        let expected = [
            (50, false),
            (50, true),
            (59, false),
            (90, true),
            (300, true),
        ];
        assert_eq!(near, expected);
        assert_eq!(stacks.within([50.0, 50.0], 1.0).count(), 0);
        assert_eq!(stacks.within([-50.0, 0.0], 1.0).count(), 0);
        assert!(Stacks::of(&[]).is_none());
    }
}
