//! What a model's measures say, as numbers for the shape file and as text.

use std::fmt::Write;

use serde::Serialize;

use crate::errors::{BANDS, SIDES, STEP_M};
use crate::{
    CELL_M, Cloud, Difference, Errors, Mask, Points, SideOffsets, Site, Support, Triangle,
    WallsAndRoofs, differences, on_neighbours, past_support, section_mask,
};

/// Tops nearer than this are no difference.
const PATCH_OVER_M: f64 = 1.0;
pub const LEAST_PATCH_M2: f64 = 4.0;
pub const MOST_PATCHES: usize = 10;
/// The differences of each kind that `try_report` names.
const MOST_NAMED: usize = 4;
/// The lines the plan areas are told in, near enough.
const AREA_LINES: f64 = 12.0;

/// What is kept of a score: `Measured` in pipeline/assayer/score-file.ts.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Measured {
    /// How many points the shapes were measured on.
    pub points: usize,
    /// The file's shape's; none when no wall of it stands so far past the footprint.
    pub past_support_m: Option<f64>,
    pub past_silent_share: Option<f64>,
    pub versions: Versions,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Versions {
    pub today: Version,
    /// None, and no field, when there is no shape file yet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<Version>,
}

/// A shape's errors to 1 mm, none where no point measured one.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub wall_m: Option<f64>,
    pub roof_m: Option<f64>,
    pub triangles: usize,
}

impl Version {
    fn of(errors: &Errors, triangles: &[Triangle]) -> Version {
        Version {
            wall_m: errors.wall.map(|wall| rounded(wall, 3)),
            roof_m: errors.roof.map(|roof| rounded(roof, 3)),
            triangles: triangles.len(),
        }
    }
}

/// The number to so many digits, as it is written: the nearest to what it is, as Python rounds.
pub(crate) fn rounded(number: f64, digits: usize) -> f64 {
    let written = format!("{number:.digits$}");
    written.parse().expect("a number as it was written")
}

/// The score: today's shape and the file's on the same points, as text and as numbers, then where
/// the file's is wrong. `cloud` is made with the model's outline, and `all` are the points it is of
/// with the noise.
pub fn score_report(
    cloud: &Cloud,
    all: &Points,
    site: &Site,
    today: &[Triangle],
    model: Option<&[Triangle]>,
) -> (String, Measured) {
    let mut out = String::new();
    let measured = WallsAndRoofs::of(cloud);
    let areas: Vec<f64> = measured.plans.iter().map(area).collect();
    let mean_area = mean(&areas);
    line(
        &mut out,
        format_args!(
            "{} wall and {} roof points; mean plan area {mean_area:.0} m2",
            measured.wall.len(),
            measured.roof.len(),
        ),
    );
    line(
        &mut out,
        format_args!(
            "            wall mean/median  <1 m    roof mean/median  <1 m   \
             surface >1.5 m from points   area err   outside   triangles"
        ),
    );
    let mut told = |name: &str, triangles: &[Triangle]| {
        let errors = measured.errors(triangles);
        let plans = Plans::of(&measured, triangles);
        let far = errors.surface_far;
        line(
            &mut out,
            format_args!(
                "  {name:9} {}   {}   {:>13}  {:18.1}%  {:6.0} m2  {:8}",
                columns(errors.wall, errors.wall_median, errors.wall_near),
                columns(errors.roof, errors.roof_median, errors.roof_near),
                far.map_or("none".to_owned(), |far| format!("{far:.0}%")),
                percent(mean(&plans.differ), mean_area),
                mean(&plans.outside),
                triangles.len(),
            ),
        );
        (Version::of(&errors, triangles), plans)
    };
    let (of_today, _) = told("today", today);
    let of_model = model.map(|model| told("model", model));
    match (model, &of_model) {
        (Some(model), Some((_, plans))) => {
            line(
                &mut out,
                format_args!("\nWhere the model differs from the points"),
            );
            plan_areas(&mut out, &measured, &areas, plans);
            wall_offsets(&mut out, &measured, model);
            let high = measured.heights.last().expect("a height at least") + STEP_M / 2.0;
            patches(&mut out, cloud, model, mean_area * high);
        }
        _ => line(&mut out, format_args!("no shape file yet: run new")),
    }

    drop(measured); // its points and trees are not needed for the support, which takes the most
    let past = model.and_then(|model| past_support(all, site, model));
    let numbers = Measured {
        points: cloud.scored(),
        past_support_m: past.map(|Support { away_m, .. }| rounded(away_m, 3)),
        past_silent_share: past.map(|Support { silent, .. }| rounded(silent, 2)),
        versions: Versions {
            today: of_today,
            model: of_model.map(|(version, _)| version),
        },
    };
    (out, numbers)
}

pub(crate) fn line(out: &mut String, text: std::fmt::Arguments) {
    writeln!(out, "{text}").expect("a string takes all");
}

fn area(mask: &Mask) -> f64 {
    mask.count() as f64 * CELL_M * CELL_M
}

fn mean(values: &[f64]) -> f64 {
    values.iter().sum::<f64>() / values.len().max(1) as f64
}

/// The part's share of the whole, %; 0 of nothing.
fn percent(part: f64, whole: f64) -> f64 {
    if whole > 0.0 {
        100.0 * part / whole
    } else {
        0.0
    }
}

/// A wall or a roof error's three columns.
fn columns(mean: Option<f64>, median: Option<f64>, near: Option<f64>) -> String {
    match (mean, median, near) {
        (Some(mean), Some(median), Some(near)) => {
            format!("{mean:5.2} / {median:.2} m  {near:4.0}%")
        }
        _ => format!("{:>19}", "no points"),
    }
}

/// A model's sections beside the building's plans, in square metres at each height.
struct Plans {
    /// The section's ground that is the building's.
    drawn: Vec<f64>,
    /// The cells of it that are in one of the two alone.
    differ: Vec<f64>,
    /// The section's ground that is not.
    outside: Vec<f64>,
}

impl Plans {
    fn of(measured: &WallsAndRoofs, triangles: &[Triangle]) -> Plans {
        let own = &measured.cloud.mask;
        let mut plans = Plans {
            drawn: vec![],
            differ: vec![],
            outside: vec![],
        };
        for (z, plan) in measured.heights.iter().zip(&measured.plans) {
            let whole = section_mask(&measured.cloud.grid, triangles, *z);
            let drawn = whole.and(own);
            let both = area(&drawn.and(plan));
            plans.outside.push(area(&whole) - area(&drawn));
            plans.differ.push(area(&drawn) + area(plan) - 2.0 * both);
            plans.drawn.push(area(&drawn));
        }
        plans
    }
}

fn plan_areas(out: &mut String, measured: &WallsAndRoofs, areas: &[f64], plans: &Plans) {
    line(
        out,
        format_args!(
            "Plan area by height, m2 (LiDAR, model, difference; \
             error = cells that disagree, % of mean plan area)"
        ),
    );
    let heights = &measured.heights;
    let size = (heights.len() as f64 / AREA_LINES)
        .round_ties_even()
        .max(1.0) as usize;
    for first in (0..heights.len()).step_by(size) {
        let part = first..heights.len().min(first + size);
        let (of_points, of_model) = (mean(&areas[part.clone()]), mean(&plans.drawn[part.clone()]));
        line(
            out,
            format_args!(
                "  z {:5.0} to {:3.0}:  {of_points:6.0} {of_model:6.0} {:+6.0}   err {:4.1}%",
                heights[first] - STEP_M / 2.0,
                heights[part.end - 1] + STEP_M / 2.0,
                of_model - of_points,
                percent(mean(&plans.differ[part]), mean(areas)),
            ),
        );
    }
}

fn wall_offsets(out: &mut String, measured: &WallsAndRoofs, triangles: &[Triangle]) {
    line(
        out,
        format_args!(
            "\nWalls: median offset of the points from the model by side, m \
             (+ = points outside, model too small there; - = model too big; . = few points)"
        ),
    );
    let sides: String = SIDES.map(|side| format!("{side:>8}")).concat();
    line(out, format_args!("  z range      {sides}"));
    let offsets = measured.side_offsets(triangles);
    debug_assert_eq!(offsets.bands.len(), BANDS);
    for band in offsets.bands.iter().rev() {
        let sides = band.sides.map(|side| match side {
            Some(offset) => format!("{offset:+8.2}"),
            None => format!("{:>8}", '.'),
        });
        line(
            out,
            format_args!("  {:4.0} to {:4.0} {}", band.from, band.to, sides.concat()),
        );
    }
}

/// The biggest places where the tops of the points and the model are over 1 m apart. `volume` is the
/// building's, near enough.
fn patches(out: &mut String, cloud: &Cloud, triangles: &[Triangle], volume: f64) {
    line(
        out,
        format_args!(
            "\nBiggest patches where the tops disagree by over 1 m \
             (100 m3 = {:.2}% of the area error)",
            percent(100.0, volume)
        ),
    );
    let found = differences(cloud, triangles, PATCH_OVER_M, LEAST_PATCH_M2);
    for patch in found.iter().take(MOST_PATCHES) {
        let [x0, y0, x1, y1] = patch.bounds;
        line(
            out,
            format_args!(
                "  {:7} {:5.0} m2, {:6.0} m3: LiDAR top {:6.1}, model top {:6.1};  \
                 x {x0:6.1} to {x1:6.1}, y {y0:6.1} to {y1:6.1}",
                kind(patch.missing),
                patch.area_m2,
                patch.volume_m3,
                patch.survey_top,
                patch.model_top,
            ),
        );
    }
    if found.is_empty() {
        line(out, format_args!("  none"));
    }
}

fn kind(missing: bool) -> &'static str {
    if missing { "MISSING" } else { "EXTRA" }
}

/// What `try_report` finds.
#[derive(Debug, Clone, PartialEq)]
pub struct Tried {
    /// The model's errors, its walls' offsets by side and where it differs, in a few lines.
    pub text: String,
    /// Every difference, those that the text does not name too.
    pub differences: Vec<Difference>,
    pub offsets: SideOffsets,
}

/// A side that has no offset is not told as a right one: what `side_offsets` finds none for.
pub(crate) const NO_OFFSET: [&str; 2] = [
    "none: no offset found: the wall is over 3 m off or too low, or has too few points;",
    "not that it is right",
];

/// How a model stands against the points, and where it is wrong.
pub fn try_report(cloud: &Cloud, triangles: &[Triangle]) -> Tried {
    let mut out = String::new();
    let measured = WallsAndRoofs::of(cloud);
    let errors = measured.errors(triangles);
    let error = |mean: Option<f64>, median: Option<f64>| match (mean, median) {
        (Some(mean), Some(median)) => format!("{mean:.2} m (median {median:.2})"),
        _ => "no points".to_owned(),
    };
    line(
        &mut out,
        format_args!(
            "wall {}, roof {}, on {} points",
            error(errors.wall, errors.wall_median),
            error(errors.roof, errors.roof_median),
            in_thousands(cloud.scored())
        ),
    );
    let offsets = measured.side_offsets(triangles);
    line(&mut out, format_args!("{}", walls_by_side(&offsets)));
    if offsets.sides.contains(&None) {
        line(&mut out, format_args!("  {}", NO_OFFSET.join(" ")));
    }
    let found = differences(cloud, triangles, PATCH_OVER_M, LEAST_PATCH_M2);
    let kinds = [true, false].map(|missing| {
        let of_kind: Vec<&Difference> = found.iter().filter(|d| d.missing == missing).collect();
        (kind(missing), of_kind)
    });
    for (kind, of_kind) in &kinds {
        for difference in of_kind.iter().take(MOST_NAMED) {
            let [x0, y0, x1, y1] = difference.bounds;
            line(
                &mut out,
                format_args!(
                    "{kind} {:.0} m2, {:.0} m3: survey top {:.1}, model top {:.1}; \
                     x {x0:.1} to {x1:.1}, y {y0:.1} to {y1:.1}",
                    difference.area_m2,
                    difference.volume_m3,
                    difference.survey_top,
                    difference.model_top,
                ),
            );
        }
    }
    for (kind, of_kind) in &kinds {
        if of_kind.len() > MOST_NAMED {
            let more = of_kind.len() - MOST_NAMED;
            line(&mut out, format_args!("{more} more {kind}"));
        }
    }
    let beside = on_neighbours(cloud, triangles, LEAST_PATCH_M2);
    for patch in beside.iter().take(MOST_NAMED) {
        let [x0, y0, x1, y1] = patch.bounds;
        line(
            &mut out,
            format_args!(
                "ON A NEIGHBOUR {:.0} m2: model top {:.1}; x {x0:.1} to {x1:.1}, y {y0:.1} to \
                 {y1:.1}; the points there are the neighbour's: draw the model back from there",
                patch.area_m2, patch.model_top,
            ),
        );
    }
    if beside.len() > MOST_NAMED {
        let more = beside.len() - MOST_NAMED;
        line(&mut out, format_args!("{more} more ON A NEIGHBOUR"));
    }
    Tried {
        text: out,
        differences: found,
        offsets,
    }
}

/// Each side's median offset in one line.
pub(crate) fn walls_by_side(offsets: &SideOffsets) -> String {
    let sides = SIDES.iter().zip(offsets.sides);
    let told = sides.map(|(side, offset)| match offset {
        Some(offset) => format!("{side} {offset:+.2}"),
        None => format!("{side} none"),
    });
    let told: Vec<String> = told.collect();
    format!(
        "walls by side, m (+ the points stand outside): {}",
        told.join(", ")
    )
}

/// A count with a comma after each three digits.
pub(crate) fn in_thousands(count: usize) -> String {
    let digits = count.to_string();
    let mut out = String::new();
    for (k, digit) in digits.chars().enumerate() {
        if k > 0 && (digits.len() - k).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_number_is_rounded_as_it_is_written() {
        assert_eq!(rounded(0.1234, 3), 0.123);
        assert_eq!(rounded(0.0005, 3), 0.001); // the number is a hair over
        assert_eq!(rounded(0.125, 2), 0.12); // half way goes to the even digit
        assert_eq!(rounded(2.0, 3), 2.0);
    }

    #[test]
    fn a_count_has_a_comma_after_each_three_digits() {
        let told = [0, 999, 1000, 41202, 5555981].map(in_thousands);
        assert_eq!(told, ["0", "999", "1,000", "41,202", "5,555,981"]);
    }
}
