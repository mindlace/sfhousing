//! A building's points and the ground that is the building's.

use std::sync::Arc;

use kiddo::{ImmutableKdTree, SquaredEuclidean};

use crate::{CELL_M, Grid, Ground, LEAST_PATCH_M2, Mask, Points, Site};

/// Of what a plan leaves out as narrow, a line of cells narrower than this twice is no part.
const LINE_OPEN_M: f64 = 0.25;
/// Points this far past the footprint, or a model's outline, count.
pub const OUTLINE_REACH_M: f64 = 1.0;
/// Gaps in a plan narrower than twice this are closed.
pub const CLOSE_M: f64 = 0.75;
/// Spikes narrower than twice this are dropped.
pub const OPEN_M: f64 = 1.0;
/// A point this far under the tops about it stands on a wall.
pub const WALL_BELOW_TOP_M: f64 = 1.0;
/// The cells across that a point's tops are taken from.
pub const WALL_WINDOW: usize = 7;

// A point with fewer points about it (itself among them) is a stray: an echo off glass, a bird, a
// rail. Heights count a third, as the beams leave a wall's rows farther apart than its columns.
pub const STRAY_HEIGHT_SCALE: f64 = 0.33;
pub const STRAY_RADIUS_M: f64 = 0.7;
pub const STRAY_LEAST_POINTS: usize = 14;

/// Each ground is kept to a few nanometres by itself, so two that share an edge can lie a hair
/// apart, and that hair would be the building's. Gaps narrower than twice this are closed. A true
/// gap of the map that narrow is closed too: the Python left it open, and there the building's reach
/// ran into it, which can move the grid by up to a metre.
const HAIR_M: f64 = 0.001;

/// The share of the building's cells whose tops are at most `Cloud::top`, %.
const TOP_SHARE: f64 = 99.8;

/// A building's points, and which of them are the building's own.
#[derive(Debug, Clone)]
pub struct Cloud {
    /// None of them noise.
    pub points: Arc<Points>,
    /// Whether `points` are a copy, made without the noise of those it was given.
    has_own_points: bool,
    pub grid: Grid,
    /// The ground that is the building's: the footprint and the outlines grown by
    /// `OUTLINE_REACH_M`, less the neighbours' ground outside the footprint.
    pub reach: Ground,
    /// The cells on the reach.
    pub mask: Mask,
    /// The highest point in each cell that is no stray, as `Grid::heights` gives them.
    pub heights: Vec<f64>,
    /// Per point: whether it is over the reach.
    pub inside: Vec<bool>,
    /// The cells on the neighbours' ground outside the footprint.
    pub(crate) neighbours: Mask,
    /// Per point: whether it is on the grid over a neighbour's ground, as it is drawn, and not over
    /// the footprint.
    pub on_neighbours: Vec<bool>,
    /// Per point: whether it is on the grid and no stray.
    pub kept: Vec<bool>,
    /// Per point: whether the tops about it are over `WALL_BELOW_TOP_M` higher.
    pub on_wall: Vec<bool>,
    /// The building's height, but for the highest few cells: a mast is not its top.
    pub top: f64,
}

impl Cloud {
    /// The points less those the survey calls noise. `outlines` are the plans of the models that
    /// are measured on them.
    pub fn of(points: Arc<Points>, site: &Site, outlines: &[Ground]) -> Cloud {
        let has_own_points = points.noise.contains(&true);
        let points = if has_own_points {
            Arc::new(points.without_noise())
        } else {
            points
        };
        let own = outlines
            .iter()
            .fold(site.footprint.clone(), |own, outline| own.union(outline));
        let others = site
            .neighbours
            .iter()
            .map(|neighbour| neighbour.ground.less(&site.footprint))
            .fold(Ground::from_rings(&[]), |all, ground| all.union(&ground))
            .closed(HAIR_M);
        let reach = own.buffer(OUTLINE_REACH_M).less(&others);
        let grid = Grid::over(reach.bounds().unwrap_or_default());
        let mask = grid.inside(&reach);

        let plan = |at: &[f64; 3]| [at[0], at[1]];
        let mut kept: Vec<bool> = points.xyz.iter().map(|at| grid.holds(plan(at))).collect();
        let inside = points
            .xyz
            .iter()
            .zip(&kept)
            .map(|(at, held)| *held && mask.cells[grid.index(plan(at))])
            .collect();
        let neighbours = grid.inside(&others);
        let by_edge = grid.by_edge(&others);
        let on_neighbours = points
            .xyz
            .iter()
            .zip(&kept)
            .map(|(at, held)| {
                let (at, cell) = (plan(at), grid.index(plan(at)));
                // a cell by the edge is on both sides of it, and there each point is looked at
                let is_on = if by_edge.cells[cell] {
                    others.contains(at) && !site.footprint.contains(at)
                } else {
                    neighbours.cells[cell]
                };
                *held && is_on
            })
            .collect();
        let mut not_stray = crowded(scaled(chosen(&points.xyz, &kept)), STRAY_RADIUS_M).into_iter();
        for kept in kept.iter_mut().filter(|held| **held) {
            *kept = not_stray.next().expect("an answer for every point held");
        }

        let heights = grid.heights_of(chosen(&points.xyz, &kept));
        let about = about(&heights, grid.columns, WALL_WINDOW, f64::max);
        let on_wall = points
            .xyz
            .iter()
            .map(|at| about[grid.index(plan(at))] - at[2] > WALL_BELOW_TOP_M)
            .collect();
        let tops = heights.iter().zip(&mask.cells).filter(|(_, own)| **own);
        let top = percentile(tops.map(|(z, _)| *z).collect(), TOP_SHARE).unwrap_or(0.0);
        Cloud {
            points,
            has_own_points,
            grid,
            reach,
            mask,
            heights,
            inside,
            neighbours,
            on_neighbours,
            kept,
            on_wall,
            top,
        }
    }

    /// Whether the point is the building's and no stray.
    pub fn counted(&self, i: usize) -> bool {
        self.inside[i] && self.kept[i]
    }

    /// How many points shapes are measured against.
    pub fn scored(&self) -> usize {
        (0..self.points.xyz.len())
            .filter(|i| self.counted(*i))
            .count()
    }

    /// The building's cells whose top reaches z, thin gaps closed and thin spikes dropped.
    pub fn plan(&self, z: f64) -> Mask {
        self.plan_of(&self.heights, z)
    }

    /// The highest point in each cell that is no stray and over no neighbour's ground; minus
    /// infinity in one that holds none.
    pub(crate) fn seen_tops(&self) -> Vec<f64> {
        let flags = self.kept.iter().zip(&self.on_neighbours);
        let points = self.points.xyz.iter().zip(flags);
        let seen = points.filter(|(_, (kept, on_neighbours))| **kept && !**on_neighbours);
        self.grid.tops_of(seen.map(|(at, _)| *at))
    }

    /// The plan from other tops than `heights`.
    pub(crate) fn plan_of(&self, tops: &[f64], z: f64) -> Mask {
        plan_on(&self.mask, tops, z)
    }

    /// The share, 0 to 1, of the length round a plan (its holes too) that lies where the building's
    /// reach ends and is no edge the points show. They show one where a point within two cells past
    /// the plan is under z and none is as high: where one is as high, an overhang, a yard or a tree goes on,
    /// and where there is none nothing says that the building ends. An edge towards a neighbour's
    /// ground is the map's, and not counted as cut off. It is no number for a plan of no cells.
    pub(crate) fn cut_off_share(&self, plan: &Mask, seen_tops: &[f64], z: f64) -> f64 {
        // a cell on a shared wall's line has points of both sides
        let by_neighbours = self.neighbours.grown(1);
        let own = self.mask.cells.iter().zip(&by_neighbours.cells);
        let past = own.map(|(own, by_neighbour)| !own && !by_neighbour);
        let past = Mask {
            cells: past.collect(),
            ..self.mask
        };
        let near = |cells: Vec<bool>| Mask { cells, ..self.mask }.grown(1);
        let goes_on = seen_tops.iter().zip(&past.cells);
        let goes_on = near(goes_on.map(|(top, past)| *past && *top >= z).collect());
        let ends = seen_tops.iter().zip(&plan.cells);
        let ends = ends.map(|(top, own)| !own && top.is_finite() && *top < z);
        let ends = near(ends.collect());
        // the heights that empty cells take run out up to a cell before the reach does
        let limit = past.grown(1);
        let (mut round, mut cut) = (0, 0);
        for beyond in plan.beyond_edges() {
            round += 1;
            let is_shown = ends.cells[beyond] && !goes_on.cells[beyond];
            cut += usize::from(limit.cells[beyond] && !is_shown);
        }
        cut as f64 / round as f64
    }

    /// The square metres of parts under 2 m wide, `LEAST_PATCH_M2` or more each, that reach height z
    /// and that `plan` leaves out.
    pub fn narrow_m2(&self, z: f64) -> f64 {
        let all = reaching(&self.mask, &self.heights, z);
        let left = all.without(&all.opened(OPEN_M)).opened(LINE_OPEN_M);
        let parts = left.patches().into_iter().map(|part| part.len());
        let areas = parts.map(|cells| cells as f64 * CELL_M * CELL_M);
        // the sum of none is -0
        areas.filter(|area| *area >= LEAST_PATCH_M2).sum::<f64>() + 0.0
    }

    /// What it takes in memory besides the points it was given.
    pub fn bytes(&self) -> usize {
        let points = if self.has_own_points {
            self.points.bytes()
        } else {
            0
        };
        let ground: usize = self.reach.rings().iter().map(|ring| 16 * ring.len()).sum();
        let by_cell = size_of_val(self.heights.as_slice())
            + self.mask.cells.len()
            + self.neighbours.cells.len();
        let by_point = [&self.inside, &self.on_neighbours, &self.kept, &self.on_wall];
        points + ground + by_cell + by_point.map(Vec::len).iter().sum::<usize>()
    }

    /// Whether the survey has a point of the building.
    pub fn has_points(&self) -> bool {
        (0..self.points.xyz.len()).any(|i| self.counted(i))
    }
}

/// The mask's cells whose top reaches z, thin gaps closed and what is under 2 m wide dropped.
fn plan_on(mask: &Mask, tops: &[f64], z: f64) -> Mask {
    reaching(mask, tops, z).opened(OPEN_M)
}

/// The mask's cells whose top reaches z, thin gaps closed.
fn reaching(mask: &Mask, tops: &[f64], z: f64) -> Mask {
    let reached = Mask {
        cells: tops.iter().map(|top| *top >= z).collect(),
        ..*mask
    };
    reached.and(mask).closed(CLOSE_M).and(mask)
}

/// The points that are chosen. No list is made of them: a large building's takes 130 MB.
pub(crate) fn chosen(points: &[[f64; 3]], chosen: &[bool]) -> impl Iterator<Item = [f64; 3]> {
    let pairs = points.iter().zip(chosen);
    pairs.filter(|(_, is)| **is).map(|(at, _)| *at)
}

/// Per point: whether enough others stand about it.
pub fn not_stray(points: &[[f64; 3]]) -> Vec<bool> {
    crowded(scaled(points.iter().copied()), STRAY_RADIUS_M)
}

/// The points with their heights as strays are told by.
fn scaled(points: impl Iterator<Item = [f64; 3]>) -> Vec<[f64; 3]> {
    points
        .map(|[x, y, z]| [x, y, z * STRAY_HEIGHT_SCALE])
        .collect()
}

/// Per place: whether `STRAY_LEAST_POINTS` of them, itself among them, are at most `radius` off.
fn crowded(places: Vec<[f64; 3]>, radius: f64) -> Vec<bool> {
    let tree: ImmutableKdTree<f64, 3> =
        ImmutableKdTree::new_from_slice(&places).expect("fewer points than a u32 counts");
    let enough = |at: &[f64; 3]| {
        let about = tree
            .query(at)
            // the distance is squared, and one of just the radius counts
            .within::<SquaredEuclidean<f64>>(radius * radius)
            .unsorted()
            .iter();
        about.take(STRAY_LEAST_POINTS).count() == STRAY_LEAST_POINTS
    };
    places.iter().map(enough).collect()
}

/// What `of` makes (the most, the least) of the `window` by `window` cells about each.
pub(crate) fn about(
    heights: &[f64],
    columns: usize,
    window: usize,
    of: fn(f64, f64) -> f64,
) -> Vec<f64> {
    let reach = window / 2;
    let along: Vec<f64> = heights
        .chunks_exact(columns)
        .flat_map(|line| {
            (0..columns).map(move |at| {
                let near = &line[at.saturating_sub(reach)..columns.min(at + reach + 1)];
                near.iter().copied().fold(line[at], of)
            })
        })
        .collect();
    let rows = heights.len() / columns;
    (0..heights.len())
        .map(|cell| {
            let (row, column) = (cell / columns, cell % columns);
            (row.saturating_sub(reach)..rows.min(row + reach + 1))
                .map(|row| along[row * columns + column])
                .fold(along[cell], of)
        })
        .collect()
}

/// The value that `share` percent of the values are at most, between the two nearest as numpy takes
/// it; none of no values.
pub(crate) fn percentile(values: Vec<f64>, share: f64) -> Option<f64> {
    percentiles(values, [share]).map(|[value]| value)
}

/// The values at several shares, for one sorting.
pub(crate) fn percentiles<const N: usize>(
    mut values: Vec<f64>,
    shares: [f64; N],
) -> Option<[f64; N]> {
    values.sort_unstable_by(f64::total_cmp);
    let last = values.len().checked_sub(1)?;
    Some(shares.map(|share| {
        let at = share / 100.0 * last as f64;
        let low = values[at.floor() as usize];
        let high = values[at.ceil() as usize];
        low + (high - low) * at.fract()
    }))
}

pub(crate) fn median(values: Vec<f64>) -> Option<f64> {
    percentile(values, 50.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_percentile_lies_between_the_two_nearest() {
        // numpy's percentile gives the same
        let values = vec![4.0, 1.0, 3.0, 2.0];
        assert_eq!(percentile(values.clone(), 50.0), Some(2.5));
        assert_eq!(percentile(values.clone(), 0.0), Some(1.0));
        assert_eq!(percentile(values.clone(), 100.0), Some(4.0));
        assert!((percentile(values, 99.8).unwrap() - 3.994).abs() < 1e-12);
        assert_eq!(percentile(vec![7.0], 99.8), Some(7.0));
        assert_eq!(percentile(vec![], 50.0), None);
    }

    #[test]
    fn a_point_at_just_the_radius_counts() {
        // half a metre and its square are exact, so the last place is at just the radius
        let mut places = vec![[0.0, 0.0, 0.0]; STRAY_LEAST_POINTS - 1];
        assert!(crowded(places.clone(), 0.5).iter().all(|is| !is));
        places.push([0.5, 0.0, 0.0]);
        assert!(crowded(places.clone(), 0.5).iter().all(|is| *is));
        places[STRAY_LEAST_POINTS - 1] = [0.5 + f64::EPSILON, 0.0, 0.0];
        assert!(crowded(places.clone(), 0.5).iter().all(|is| !is));
    }

    #[test]
    fn a_point_past_the_strays_radius_does_not_count() {
        let mut points = vec![[0.0, 0.0, 0.0]; STRAY_LEAST_POINTS - 1];
        points.push([0.69, 0.0, 0.0]);
        assert!(not_stray(&points).iter().all(|kept| *kept));
        points[STRAY_LEAST_POINTS - 1] = [0.71, 0.0, 0.0];
        assert!(not_stray(&points).iter().all(|kept| !kept));
        // a height counts a third
        points[STRAY_LEAST_POINTS - 1] = [0.0, 0.0, 2.1];
        assert!(not_stray(&points).iter().all(|kept| *kept));
    }

    #[test]
    fn the_tops_about_a_cell_are_three_cells_off_at_most() {
        let columns = 9;
        let mut heights = vec![0.0; 9 * columns];
        heights[4 * columns + 4] = 5.0;
        let about = about(&heights, columns, WALL_WINDOW, f64::max);
        let high = |row: usize, column: usize| about[row * columns + column] == 5.0;
        assert!(high(1, 1) && high(7, 7) && high(4, 1));
        assert!(!high(0, 4) && !high(4, 8));
        heights[4 * columns + 4] = -5.0;
        let least = super::about(&heights, columns, 3, f64::min);
        assert_eq!(least.iter().filter(|z| **z == -5.0).count(), 9);
    }
}
