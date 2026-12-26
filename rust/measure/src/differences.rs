//! Where a model misses volume the survey shows, or adds some.

use crate::cloud::{median, percentile};
use crate::{CELL_M, Cloud, Grid, Mask, OPEN_M, Triangle, height_map};

/// Lower tops of the survey are street.
const LEAST_TOP_M: f64 = 2.5;

/// A patch of ground where the tops of the points and of the model are apart, in the building's
/// frame.
#[derive(Debug, Clone, PartialEq)]
pub struct Difference {
    /// Whether the survey is the higher: the model misses this, or else adds it.
    pub missing: bool,
    pub area_m2: f64,
    pub volume_m3: f64,
    /// The median top of the points there.
    pub survey_top: f64,
    /// The median top of the model there; 0 where it has none.
    pub model_top: f64,
    /// x0, y0, x1, y1 of all but the outermost 2% of its cells at each side.
    pub bounds: [f64; 4],
    /// Its cells of the cloud's grid, as (row, column).
    pub cells: Vec<(usize, usize)>,
}

/// The patches of `least_m2` or more where the tops are over `over_m` apart, the largest volume
/// first. A strip narrower than twice `OPEN_M` is none: a wall a little out of place makes one.
pub fn differences(
    cloud: &Cloud,
    triangles: &[Triangle],
    over_m: f64,
    least_m2: f64,
) -> Vec<Difference> {
    let grid = &cloud.grid;
    let model = height_map(grid, triangles);
    let own = cloud.heights.iter().zip(&cloud.mask.cells);
    let survey: Vec<f64> = own
        .map(|(top, own)| {
            if *own && *top >= LEAST_TOP_M {
                *top
            } else {
                0.0
            }
        })
        .collect();
    let mut found = Vec::new();
    for (missing, sign) in [(true, 1.0), (false, -1.0)] {
        let tops = survey.iter().zip(&model);
        let apart = Mask {
            cells: tops
                .map(|(survey, model)| sign * (survey - model) > over_m)
                .collect(),
            ..cloud.mask
        };
        for cells in apart.and(&cloud.mask).opened(OPEN_M).patches() {
            let area_m2 = cells.len() as f64 * CELL_M * CELL_M;
            if area_m2 < least_m2 {
                continue;
            }
            let tops = |of: &[f64]| -> Vec<f64> {
                let index = |(row, column): &(usize, usize)| row * grid.columns + column;
                cells.iter().map(|cell| of[index(cell)]).collect()
            };
            let (of_survey, of_model) = (tops(&survey), tops(&model));
            let apart = of_survey.iter().zip(&of_model).map(|(a, b)| (a - b).abs());
            let volume_m3 = apart.sum::<f64>() * CELL_M * CELL_M;
            found.push(Difference {
                missing,
                area_m2,
                volume_m3,
                survey_top: median(of_survey).unwrap_or(0.0),
                model_top: median(of_model).unwrap_or(0.0),
                bounds: bounds_of(grid, &cells),
                cells,
            });
        }
    }
    found.sort_by(|a, b| b.volume_m3.total_cmp(&a.volume_m3));
    found
}

/// x0, y0, x1, y1 of all but the outermost 2% of the cells at each side.
fn bounds_of(grid: &Grid, cells: &[(usize, usize)]) -> [f64; 4] {
    let side = |places: Vec<f64>, share: f64| percentile(places, share).unwrap_or(0.0);
    let x = |share| side(cells.iter().map(|cell| cell.1 as f64).collect(), share);
    let y = |share| side(cells.iter().map(|cell| cell.0 as f64).collect(), share);
    [
        grid.x0 + x(2.0) * CELL_M,
        grid.y0 + y(2.0) * CELL_M,
        grid.x0 + x(98.0) * CELL_M,
        grid.y0 + y(98.0) * CELL_M,
    ]
}

/// A patch of the model on ground that is not the building's.
#[derive(Debug, Clone, PartialEq)]
pub struct OnNeighbour {
    pub area_m2: f64,
    /// The median top of the model there.
    pub model_top: f64,
    /// As a `Difference`'s.
    pub bounds: [f64; 4],
}

/// The patches of `least_m2` or more that the model has on a neighbour's ground, the largest first:
/// no point there is the building's, so no other measure tells of them. The cloud's reach goes with
/// the model's outline everywhere else. A strip narrower than twice `OPEN_M` is none.
pub fn on_neighbours(cloud: &Cloud, triangles: &[Triangle], least_m2: f64) -> Vec<OnNeighbour> {
    let grid = &cloud.grid;
    let model = height_map(grid, triangles);
    let own = &cloud.mask.cells;
    let past = Mask {
        cells: model
            .iter()
            .zip(own)
            .map(|(top, own)| *top > 0.0 && !own)
            .collect(),
        ..cloud.mask
    };
    let mut found: Vec<OnNeighbour> = past
        .opened(OPEN_M)
        .patches()
        .iter()
        .map(|cells| {
            let tops = cells
                .iter()
                .map(|(row, column)| model[row * grid.columns + column]);
            OnNeighbour {
                area_m2: cells.len() as f64 * CELL_M * CELL_M,
                model_top: median(tops.collect()).unwrap_or(0.0),
                bounds: bounds_of(grid, cells),
            }
        })
        .filter(|patch| patch.area_m2 >= least_m2)
        .collect();
    found.sort_by(|a, b| b.area_m2.total_cmp(&a.area_m2));
    found
}
