//! Where a model and the survey are apart, and what the survey can say of each place.
//!
//! `differences` is the measure that a score's text rests on. This tells the same places apart by
//! what an agent may do about them, and it tells narrow parts, which that measure leaves out.

use serde::Serialize;

use crate::cloud::{about, chosen, median};
use crate::differences::{LEAST_TOP_M, bounds_of};
use crate::{CELL_M, Cloud, EMPTY, Mask, OPEN_M, Site, Triangle, height_map};

/// Tops nearer than this agree.
pub const AGREE_M: f64 = 1.0;
/// Smaller patches are not told.
pub const LEAST_PATCH_M2: f64 = 4.0;
/// What is told: tops further apart than `apart_m`, and patches of `least_m2` or more.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PatchLimits {
    pub apart_m: f64,
    pub least_m2: f64,
}
/// For who makes the model.
pub const TRY_LIMITS: PatchLimits = PatchLimits {
    apart_m: AGREE_M,
    least_m2: LEAST_PATCH_M2,
};
/// For who judges it: a difference that is seen on the map.
pub const REVIEW_LIMITS: PatchLimits = PatchLimits {
    apart_m: 1.5,
    least_m2: 8.0,
};
/// A narrow part is told when it is this far apart in height.
pub const NARROW_APART_M: f64 = 2.5;
/// A narrow part is 1.2 m wide or more: twice this and the grid's cell. Of 198 finished models 5 have
/// one that is missing; with half of this 13 have, thinner ones than a wall.
const NARROW_OPEN_M: f64 = 0.5;
/// A part of a patch is of another kind where it is wider than twice this.
const PART_OPEN_M: f64 = 0.5;
/// The cells across that are looked at for the wall which a narrow strip belongs to: 2 m to each side.
const WALL_CELLS: usize = 17;
/// Ground with no point is told as such where it is wider than twice this.
const UNSEEN_OPEN_M: f64 = 0.5;
/// How far a neighbour's building may reach over the line onto this building's ground. What goes
/// deeper is the building's own, however tall the neighbour is.
const ACROSS_M: f64 = 4.0;
/// The cells across that are looked at for the neighbour's height: `ACROSS_M` to each side.
const ACROSS_CELLS: usize = 33;
/// A neighbour's part on this building's ground starts this near the line or nearer.
const FROM_LINE_M: f64 = 1.0;
/// A neighbour may be drawn this much higher than the wall that is seen of it.
const DRAWN_OVER_M: f64 = 2.0;
/// The cells of a neighbour's ground by the line that are not asked for its surveyed height.
const LINE_CELLS: usize = 2;
/// The places of a patch that are asked which neighbour is nearest.
const ASKED_CELLS: usize = 25;

/// What the survey says of a patch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum PatchKind {
    /// The building's own points stand over the model.
    Missing,
    /// The model stands over the building's own points.
    Extra,
    /// The model has a part and the survey no point there.
    NoPoints,
    /// The model stands on a neighbour's mapped ground, where the points are not at its height.
    OnNeighbour,
    /// The map gives the ground to one building and the heights fit the other.
    Whose,
}

impl PatchKind {
    pub const ALL: [PatchKind; 5] = [
        PatchKind::Missing,
        PatchKind::Extra,
        PatchKind::NoPoints,
        PatchKind::OnNeighbour,
        PatchKind::Whose,
    ];

    pub fn name(self) -> &'static str {
        match self {
            PatchKind::Missing => "MISSING",
            PatchKind::Extra => "EXTRA",
            PatchKind::NoPoints => "NO POINTS",
            PatchKind::OnNeighbour => "ON A NEIGHBOUR",
            PatchKind::Whose => "WHOSE?",
        }
    }
}

/// A patch of ground of one kind, in the building's frame.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Patch {
    pub kind: PatchKind,
    /// Under twice `OPEN_M` wide.
    pub narrow: bool,
    pub area_m2: f64,
    /// Between the two tops; under the model's where no point is.
    pub volume_m3: f64,
    /// The median top of the points there; none where there is no point.
    pub survey_top: Option<f64>,
    /// The median top of the model there; 0 where it has none.
    pub model_top: f64,
    /// Whether the map gives the ground to a neighbour.
    pub on_neighbours_ground: bool,
    /// The neighbour that the patch is on, or that is as tall across the line.
    pub neighbour: Option<String>,
    /// x0, y0, x1, y1 of all but the outermost 2% of its cells at each side.
    pub bounds: [f64; 4],
    /// Its cells of the cloud's grid, as (row, column).
    #[serde(skip)]
    pub cells: Vec<(usize, usize)>,
}

impl Patch {
    /// Whether the points stand over the model there by so much or more, from top to top.
    pub fn survey_is_higher(&self, by_m: f64) -> bool {
        self.survey_top
            .is_some_and(|top| top - self.model_top >= by_m)
    }
}

/// What each cell of the cloud's grid holds.
struct Cells<'a> {
    cloud: &'a Cloud,
    site: &'a Site,
    model: Vec<f64>,
    /// The highest point, on a neighbour's ground the neighbour's; none where no point is near.
    survey: Vec<Option<f64>>,
    kinds: Vec<Option<PatchKind>>,
    limits: PatchLimits,
}

/// The ground by the neighbours' that their buildings may reach over.
struct Reached {
    by_line: Mask,
    within: Mask,
    /// Where a neighbour near by is about as high as the points or higher.
    as_high: Mask,
}

/// The patches where the model and the survey are apart, or do not agree on whose the ground is, the
/// largest volume first.
pub fn patches(
    cloud: &Cloud,
    site: &Site,
    triangles: &[Triangle],
    limits: PatchLimits,
) -> Vec<Patch> {
    let mut cells = Cells::of(cloud, site, triangles, limits);
    let reached = cells.reached_over();
    let mut found = Vec::new();
    // what is over the model and what is under it, and what is on other ground
    let sets: [&[PatchKind]; 3] = [
        &[PatchKind::Missing],
        &[PatchKind::Extra, PatchKind::NoPoints],
        &[PatchKind::OnNeighbour, PatchKind::Whose],
    ];
    for (set, on_neighbours_ground) in sets.into_iter().zip([false, false, true]) {
        let ground = if on_neighbours_ground {
            &cloud.neighbours
        } else {
            &cloud.mask
        };
        let is_of = |cell: usize| {
            ground.cells[cell] && cells.kinds[cell].is_some_and(|kind| set.contains(&kind))
        };
        let apart = cells.mask(is_of);
        let wide = apart.opened(OPEN_M);
        let narrow = apart
            .without(&wide)
            .and(&cells.stand_alone())
            .opened(NARROW_OPEN_M);
        for (mask, narrow) in [(wide, false), (narrow, true)] {
            for patch in mask.patches() {
                if !on_neighbours_ground {
                    cells.give_over(&patch, &reached);
                }
                for (kind, patch) in cells.split(patch) {
                    found.push(cells.told(kind, narrow, on_neighbours_ground, patch));
                }
            }
        }
    }
    found.sort_by(|a, b| b.volume_m3.total_cmp(&a.volume_m3));
    found
}

impl<'a> Cells<'a> {
    fn of(
        cloud: &'a Cloud,
        site: &'a Site,
        triangles: &[Triangle],
        limits: PatchLimits,
    ) -> Cells<'a> {
        let model = height_map(&cloud.grid, triangles);
        let tops = cloud.grid.tops_of(chosen(&cloud.points.xyz, &cloud.kept));
        let mask = |cells: Vec<bool>| Mask {
            cells,
            ..cloud.mask
        };
        // within a cell of one that holds a point, as the maps of the sheet have it
        let seen = mask(tops.iter().map(|top| top.is_finite()).collect()).grown(1);
        let unseen = mask(seen.cells.iter().map(|seen| !seen).collect()).opened(UNSEEN_OPEN_M);
        let survey = cloud.heights.iter().zip(&unseen.cells);
        let survey = survey
            .map(|(top, unseen)| (!unseen && *top != EMPTY).then_some(*top))
            .collect();
        let mut cells = Cells {
            cloud,
            site,
            model,
            survey,
            kinds: Vec::new(),
            limits,
        };
        cells.kinds = cells.of_ground();
        cells
    }

    fn mask(&self, is_in: impl Fn(usize) -> bool) -> Mask {
        Mask {
            cells: (0..self.model.len()).map(is_in).collect(),
            ..self.cloud.mask
        }
    }

    /// Each cell's kind by the ground it is on and the two tops.
    fn of_ground(&self) -> Vec<Option<PatchKind>> {
        let drawn = self.drawn_tops();
        let apart_m = self.limits.apart_m;
        let kind = |cell: usize| {
            let (survey, model) = (self.survey[cell], self.model[cell]);
            if self.cloud.mask.cells[cell] {
                return match survey {
                    None => (model > apart_m).then_some(PatchKind::NoPoints),
                    // lower tops with no model are street
                    Some(top) if top >= LEAST_TOP_M && top - model > apart_m => {
                        Some(PatchKind::Missing)
                    }
                    Some(top) => {
                        (model > 0.0 && model - top.max(0.0) > apart_m).then_some(PatchKind::Extra)
                    }
                };
            }
            if !self.cloud.neighbours.cells[cell] || model <= apart_m {
                return None;
            }
            Some(match survey {
                None => PatchKind::OnNeighbour,
                Some(top) if model - top > apart_m => PatchKind::OnNeighbour,
                // the model is inside what the map and the points both say is the neighbour's
                Some(top) if top - model > apart_m && (top - drawn[cell]).abs() <= apart_m => {
                    PatchKind::OnNeighbour
                }
                Some(_) => PatchKind::Whose,
            })
        };
        (0..self.model.len()).map(kind).collect()
    }

    /// The height that the neighbour of each cell is drawn at; minus infinity off their ground.
    fn drawn_tops(&self) -> Vec<f64> {
        let mut drawn = vec![f64::NEG_INFINITY; self.model.len()];
        for neighbour in &self.site.neighbours {
            let on = self.cloud.grid.inside(&neighbour.ground);
            for (top, _) in drawn.iter_mut().zip(on.cells).filter(|(_, on)| *on) {
                *top = top.max(neighbour.top_m);
            }
        }
        drawn
    }

    /// Where a neighbour's building may reach over the line onto the building's own ground.
    fn reached_over(&self) -> Reached {
        let theirs = &self.cloud.neighbours;
        let apart_m = self.limits.apart_m;
        // the building's own wall points lie a little over the line too
        let own = self.mask(|cell| !theirs.cells[cell]).grown(LINE_CELLS);
        let surveyed = |cell: usize| self.survey[cell].filter(|_| !own.cells[cell]);
        let surveyed: Vec<f64> = (0..self.survey.len())
            .map(|cell| surveyed(cell).unwrap_or(f64::NEG_INFINITY))
            .collect();
        let highest = |of: &[f64]| about(of, theirs.columns, ACROSS_CELLS, f64::max);
        let (surveyed, drawn) = (highest(&surveyed), highest(&self.drawn_tops()));
        let within = theirs.widened(ACROSS_M);
        let as_high = self.mask(|cell| {
            within.cells[cell]
                && self.survey[cell].is_some_and(|top| {
                    let over = drawn[cell] - top;
                    surveyed[cell] >= top - apart_m || (-apart_m..=DRAWN_OVER_M).contains(&over)
                })
        });
        Reached {
            by_line: theirs.widened(FROM_LINE_M),
            within,
            as_high,
        }
    }

    /// Asks whose a missing patch is, where it may be a neighbour's wall or roof: a strip along the
    /// line, by a neighbour that is about as high or higher, whatever the model has under it.
    fn give_over(&mut self, patch: &[(usize, usize)], reached: &Reached) {
        let columns = self.cloud.mask.columns;
        let cells: Vec<usize> = patch.iter().map(|(r, c)| r * columns + c).collect();
        let deep = cells.iter().filter(|cell| !reached.within.cells[**cell]);
        let is_deep = deep.count() as f64 * CELL_M * CELL_M >= self.limits.least_m2;
        if is_deep || !cells.iter().any(|cell| reached.by_line.cells[*cell]) {
            return;
        }
        // between two neighbours no place is far from both, and the whole of a house is no strip
        let mut whole = self.mask(|_| false);
        for cell in &cells {
            whole.cells[*cell] = true;
        }
        if whole.opened(ACROSS_M / 2.0 + CELL_M).count() > 0 {
            return;
        }
        for cell in cells {
            if self.kinds[cell] == Some(PatchKind::Missing) && reached.as_high.cells[cell] {
                self.kinds[cell] = Some(PatchKind::Whose);
            }
        }
    }

    /// The cells where a narrow strip is a part of its own: far apart in height, and with no wall
    /// about as high within 2 m on the side that lacks it. A wall a little out of place leaves a
    /// strip too, and it has the rest of its building beside it; the offsets by side tell of that.
    fn stand_alone(&self) -> Mask {
        let columns = self.cloud.mask.columns;
        let of_model = about(&self.model, columns, WALL_CELLS, f64::max);
        let own = self.survey.iter().zip(&self.cloud.mask.cells);
        let own: Vec<f64> = own
            .map(|(top, own)| top.filter(|_| *own).unwrap_or(f64::NEG_INFINITY))
            .collect();
        let of_survey = about(&own, columns, WALL_CELLS, f64::max);
        let footprint = self.cloud.grid.inside(&self.site.footprint);
        self.mask(|cell| {
            let (survey, model) = (self.survey[cell].unwrap_or(0.0), self.model[cell]);
            if survey > model {
                // past the footprint it is a tree or a car
                footprint.cells[cell] && survey - of_model[cell] > NARROW_APART_M
            } else {
                model - of_survey[cell].max(survey) > NARROW_APART_M
            }
        })
    }

    /// The patch by its kinds, each with a part large enough to be told. What is too small goes with
    /// the kind that has the most of it.
    fn split(&self, patch: Vec<(usize, usize)>) -> Vec<(PatchKind, Vec<(usize, usize)>)> {
        let ground = |cells: usize| cells as f64 * CELL_M * CELL_M;
        if ground(patch.len()) < self.limits.least_m2 {
            return Vec::new();
        }
        let columns = self.cloud.mask.columns;
        let index = |(row, column): (usize, usize)| row * columns + column;
        let kind_of = |at: (usize, usize)| self.kinds[index(at)];
        let count = |kind| {
            patch
                .iter()
                .filter(|at| kind_of(**at) == Some(kind))
                .count()
        };
        let Some(most) = PatchKind::ALL.into_iter().max_by_key(|kind| count(*kind)) else {
            return Vec::new();
        };
        let mut left = vec![false; self.model.len()];
        for at in &patch {
            left[index(*at)] = true;
        }
        let mut parts = Vec::new();
        for kind in PatchKind::ALL.into_iter().filter(|kind| *kind != most) {
            let of_kind = self.mask(|cell| left[cell] && self.kinds[cell] == Some(kind));
            // a line of cells by an edge is the edge's
            for part in of_kind.opened(PART_OPEN_M).patches() {
                if ground(part.len()) >= self.limits.least_m2 {
                    for at in &part {
                        left[index(*at)] = false;
                    }
                    parts.push((kind, part));
                }
            }
        }
        let rest = self.mask(|cell| left[cell]).patches().into_iter();
        parts.extend(
            rest.filter(|part| ground(part.len()) >= self.limits.least_m2)
                .map(|part| (most, part)),
        );
        parts
    }

    fn told(
        &self,
        kind: PatchKind,
        narrow: bool,
        on_neighbours_ground: bool,
        cells: Vec<(usize, usize)>,
    ) -> Patch {
        let grid = &self.cloud.grid;
        let of = |(row, column): &(usize, usize)| row * grid.columns + column;
        let of_survey: Vec<f64> = cells.iter().filter_map(|at| self.survey[of(at)]).collect();
        let has_points = kind != PatchKind::NoPoints && 2 * of_survey.len() > cells.len();
        let survey_top = median(of_survey).filter(|_| has_points);
        let volume: f64 = cells
            .iter()
            .map(|at| (self.survey[of(at)].unwrap_or(0.0).max(0.0) - self.model[of(at)]).abs())
            .sum();
        let is_a_neighbours = matches!(kind, PatchKind::OnNeighbour | PatchKind::Whose);
        Patch {
            kind,
            narrow,
            area_m2: cells.len() as f64 * CELL_M * CELL_M,
            volume_m3: volume * CELL_M * CELL_M,
            survey_top,
            model_top: median(cells.iter().map(|at| self.model[of(at)]).collect()).unwrap_or(0.0),
            on_neighbours_ground,
            neighbour: is_a_neighbours.then(|| self.nearest(&cells)).flatten(),
            bounds: bounds_of(grid, &cells),
            cells,
        }
    }

    /// The neighbour that most of the cells are nearest to.
    fn nearest(&self, cells: &[(usize, usize)]) -> Option<String> {
        let grid = &self.cloud.grid;
        let mut near = vec![0; self.site.neighbours.len()];
        for (row, column) in cells.iter().step_by(cells.len().div_ceil(ASKED_CELLS)) {
            let along = |start: f64, cell: usize| start + (cell as f64 + 0.5) * CELL_M;
            let at = [along(grid.x0, *column), along(grid.y0, *row)];
            let away = |k: &usize| self.site.neighbours[*k].ground.distance(at);
            let nearest = (0..near.len()).min_by(|a, b| away(a).total_cmp(&away(b)));
            near[nearest?] += 1;
        }
        let (most, _) = near.iter().enumerate().max_by_key(|(_, count)| **count)?;
        Some(self.site.neighbours[most].bid.clone())
    }
}
