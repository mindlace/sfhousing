//! What a model's measures say, as numbers for the shape file and as text.

use std::fmt::Write;

use serde::Serialize;

use crate::errors::{LEAST_Z_M, SIDES, STEP_M};
use crate::support::WALL_LEAN;
use crate::triangles::{length, normal};
use crate::walls::{in_cm, is_off};
use crate::{
    CELL_M, Cloud, Errors, LEAST_PATCH_M2, Mask, Patch, PatchKind, Points, Reading, SideOffsets,
    Site, Support, TRY_LIMITS, Triangle, Wall, WallsAndRoofs, differences, past_support, patches,
    section_mask,
};

/// Tops nearer than this are no difference.
const PATCH_OVER_M: f64 = 1.0;
pub const MOST_PATCHES: usize = 10;
/// The patches of each kind that `try_report` names when not all are asked for.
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
            line(&mut out, format_args!("\nWalls"));
            let offsets = measured.side_offsets(model);
            let notes = walls_notes(&offsets);
            for told in walls_told(&offsets, &site.bid, false).iter().chain(&notes) {
                line(&mut out, format_args!("{told}"));
            }
            let high = measured.heights.last().expect("a height at least") + STEP_M / 2.0;
            biggest_patches(&mut out, cloud, model, mean_area * high);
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

/// The biggest places where the tops of the points and the model are over 1 m apart. `volume` is the
/// building's, near enough.
fn biggest_patches(out: &mut String, cloud: &Cloud, triangles: &[Triangle], volume: f64) {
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
    /// The model's errors, its walls' offsets by side and where it is apart from the survey.
    pub text: String,
    /// Every patch, those that the text does not name too.
    pub patches: Vec<Patch>,
    pub offsets: SideOffsets,
}

/// How a model stands against the points, where the two are apart, and what to do about each kind.
/// A few patches of each kind are named, or `all`.
pub fn try_report(cloud: &Cloud, site: &Site, triangles: &[Triangle], all: bool) -> Tried {
    let mut out = String::new();
    let measured = WallsAndRoofs::of(cloud);
    let errors = measured.errors(triangles);
    let ends = Ends::of(triangles);
    let error = |end: f64, mean: Option<f64>, median: Option<f64>| match (mean, median) {
        _ if is_too_low(end) => "not measured".to_owned(),
        (Some(mean), Some(median)) => format!("{mean:.2} m (median {median:.2})"),
        _ => "no points".to_owned(),
    };
    line(
        &mut out,
        format_args!(
            "wall {}, roof {}, on {} points",
            error(ends.walls, errors.wall, errors.wall_median),
            error(ends.roofs, errors.roof, errors.roof_median),
            in_thousands(cloud.scored())
        ),
    );
    if let Some(why) = ends.not_measured() {
        line(&mut out, format_args!("{why}"));
    }
    let offsets = measured.side_offsets(triangles);
    let notes = walls_notes(&offsets);
    for told in walls_told(&offsets, &site.bid, all).iter().chain(&notes) {
        line(&mut out, format_args!("{told}"));
    }
    let found = patches(cloud, site, triangles, TRY_LIMITS);
    patches_told(&mut out, &site.bid, &found, all);
    Tried {
        text: out,
        patches: found,
        offsets,
    }
}

/// How high a model's walls and its roofs go; `-INFINITY` where it has none.
pub(crate) struct Ends {
    pub walls: f64,
    pub roofs: f64,
}

/// Whether what ends there is under every point that the errors take. They would then be the
/// distances of something else: a tree, a neighbour, or the model's own higher faces. A model with no
/// such faces has no end to tell of.
fn is_too_low(end: f64) -> bool {
    end.is_finite() && end <= LEAST_Z_M
}

impl Ends {
    pub fn of(triangles: &[Triangle]) -> Ends {
        let mut ends = Ends {
            walls: f64::NEG_INFINITY,
            roofs: f64::NEG_INFINITY,
        };
        for triangle in triangles {
            let normal = normal(triangle);
            let lean = WALL_LEAN * length(normal);
            let top = triangle
                .iter()
                .map(|corner| corner[2])
                .fold(f64::MIN, f64::max);
            if normal[2].abs() <= lean {
                ends.walls = ends.walls.max(top);
            } else if normal[2] > 0.0 {
                ends.roofs = ends.roofs.max(top);
            }
        }
        ends
    }

    /// Whether the walls, and the roofs, are too low to be measured.
    pub fn too_low(&self) -> (bool, bool) {
        (is_too_low(self.walls), is_too_low(self.roofs))
    }

    fn not_measured(&self) -> Option<String> {
        let (what, whose, end) = match self.too_low() {
            (true, true) => ("", "model ends", self.walls.max(self.roofs)),
            (true, false) => ("wall ", "model's walls end", self.walls),
            (false, true) => ("roof ", "model's roofs end", self.roofs),
            (false, false) => return None,
        };
        Some(format!(
            "  {what}not measured: the {whose} at z {end:.1}, and points count over {LEAST_Z_M:.1} m, \
             so a number here would be of something else: ask height, and look at the slices"
        ))
    }
}

/// The patches by kind, then once for each kind that was named what to do about it.
fn patches_told(out: &mut String, bid: &str, found: &[Patch], all: bool) {
    let most = if all { usize::MAX } else { MOST_NAMED };
    let mut more = Vec::new();
    let mut kinds = Vec::new();
    for kind in PatchKind::ALL {
        let of_kind: Vec<&Patch> = found.iter().filter(|patch| patch.kind == kind).collect();
        for patch in of_kind.iter().take(most) {
            line(out, format_args!("{}", patch_told(patch)));
        }
        if of_kind.len() > most {
            more.push(format!("{} more {}", of_kind.len() - most, kind.name()));
        }
        if !of_kind.is_empty() {
            kinds.push(kind);
        }
    }
    if !more.is_empty() {
        let more = more.join(", ");
        line(
            out,
            format_args!("{more}: scripts/assay try {bid} --all names them"),
        );
    }
    if kinds.is_empty() {
        return;
    }
    line(
        out,
        format_args!("what to do; a right model may leave every one of these standing:"),
    );
    for kind in kinds {
        line(out, format_args!("  {}: {}", kind.name(), advice(kind)));
    }
    if found.iter().any(|patch| patch.narrow) {
        line(
            out,
            format_args!("  narrow: under 2 m wide, a wall, a fin or a screen: look at the slices"),
        );
    }
}

fn advice(kind: PatchKind) -> &'static str {
    match kind {
        PatchKind::Missing => {
            "add the part if it is the building's. A neighbour's wall, a tree, a car, a canopy, a crane \
             or a tent gives this too: leave it out"
        }
        PatchKind::Extra => {
            "lower the part or take it out. Leave it where the slices show its walls or a photo its \
             roof: beams go through glass, and the survey may be older than the building"
        }
        PatchKind::NoPoints => {
            "the survey does not tell: settle it by a photo, and leave the part if it is there"
        }
        PatchKind::OnNeighbour => "draw the model back from there",
        PatchKind::Whose => {
            "the map's outline or the model is off: settle it by a photo before you change either. Add \
             it if a photo shows that it is this building's"
        }
    }
}

/// One patch in a line: its kind, its size, the two tops and its place.
fn patch_told(patch: &Patch) -> String {
    let [x0, y0, x1, y1] = patch.bounds;
    let narrow = if patch.narrow { " narrow" } else { "" };
    let size = match patch.kind {
        PatchKind::Missing | PatchKind::Extra => {
            format!("{:.0} m2, {:.0} m3", patch.area_m2, patch.volume_m3)
        }
        _ => format!("{:.0} m2", patch.area_m2),
    };
    let survey = match patch.survey_top {
        Some(top) => format!("survey top {top:.1}"),
        None => "no point there".to_owned(),
    };
    let model = if patch.model_top == 0.0 {
        "no model".to_owned()
    } else {
        format!("model top {:.1}", patch.model_top)
    };
    let neighbour = patch.neighbour.as_deref().unwrap_or("a neighbour");
    let whose = match (patch.kind, patch.on_neighbours_ground) {
        (PatchKind::Whose, true) => {
            format!("; the map gives the ground to {neighbour}, the model has it")
        }
        (PatchKind::Whose, false) => {
            format!(
                "; the map gives the ground to this building, but {neighbour} is as high or higher by it"
            )
        }
        (PatchKind::OnNeighbour, _) => format!("; the ground is {neighbour}'s"),
        _ => String::new(),
    };
    format!(
        "{}{narrow} {size}: {survey}, {model}; x {x0:.1} to {x1:.1}, y {y0:.1} to {y1:.1}{whose}",
        patch.kind.name()
    )
}

/// The thickness of a wall that is seen from inside alone, as a wall by a neighbour is.
const INNER_M: std::ops::RangeInclusive<f64> = -0.6..=-0.1;

/// What the points say of the model's walls: a number for each side, and the walls that are off.
pub(crate) fn walls_told(offsets: &SideOffsets, bid: &str, all: bool) -> Vec<String> {
    let sides = SIDES.iter().enumerate();
    let sides = sides.map(|(side, name)| {
        let of_side = offsets.of_side(side).map(|(off, _)| off);
        match (of_side, offsets.under_eave(side)) {
            (Some(off), None) => format!("{name} {off:+.2}"),
            (Some(off), Some(under)) => format!("{name} {off:+.2} and {under:+.2} under an eave"),
            (None, Some(under)) => format!("{name} {under:+.2} under an eave"),
            (None, None) => format!("{name} none"),
        }
    });
    let sides: Vec<String> = sides.collect();
    let mut told = vec![format!(
        "walls by side, m (+ the points stand outside): {}",
        sides.join(", ")
    )];
    let off: Vec<String> = offsets
        .walls
        .iter()
        .filter_map(|wall| wall_off(offsets, wall))
        .collect();
    let most = if all { usize::MAX } else { MOST_NAMED };
    told.extend(off.iter().take(most).cloned());
    if off.len() > most {
        let more = off.len() - most;
        told.push(format!(
            "{more} more WALL OFF: scripts/assay try {bid} --all names them"
        ));
    }
    told
}

/// What there is to know of those lines: what to do about a wall that is off, what a side under an
/// eave or by a neighbour means, and the walls that nothing tells of. Why a wall has no line is in
/// pipeline/towers/README.md.
pub(crate) fn walls_notes(offsets: &SideOffsets) -> Vec<String> {
    let mut told = Vec::new();
    if (offsets.walls.iter()).any(|wall| wall_off(offsets, wall).is_some()) {
        told.push(
            "  WALL OFF: look at a slice. When the line is the wall, move only the wall: the roof's \
             edge stays where the points show it, further out too. Leave a screen, a rail, a \
             neighbour's wall"
                .to_owned(),
        );
    }
    if (0..SIDES.len()).any(|side| offsets.under_eave(side).is_some()) {
        told.push(
            "  under an eave: the wall stands so far in under a roof's edge that is drawn right: \
             leave it, or draw the wall in and the edge where it is"
                .to_owned(),
        );
    }
    told.extend(by_neighbours(offsets));
    let looked_for = [0, 1, 2, 3].map(|side| offsets.looked_for(side));
    let mut untold: Vec<String> = SIDES
        .iter()
        .zip(&looked_for)
        .filter(|(_, [_, without])| !without.is_empty())
        .map(|(side, [all, without])| {
            let long: f64 = without.iter().map(|wall| wall.length()).sum();
            format!(
                "{side} {} of {} walls ({long:.0} m)",
                without.len(),
                all.len()
            )
        })
        .collect();
    let bare = SIDES
        .iter()
        .zip(&looked_for)
        .filter(|(_, [all, _])| all.is_empty());
    let bare: Vec<&str> = bare.map(|(side, _)| *side).collect();
    if !bare.is_empty() {
        untold.push(format!("{} no wall to look for", bare.join(", ")));
    }
    if !untold.is_empty() {
        told.push(format!(
            "  no line: {}; nothing tells of these: slices, ask near",
            untold.join(", ")
        ));
    }
    told
}

/// Whether the wall is seen from inside, and no further in than a wall is thick.
fn is_inner(offsets: &SideOffsets, wall: &Wall, off: f64) -> bool {
    wall.by_neighbour && !offsets.over_line[wall.side] && INNER_M.contains(&in_cm(off))
}

/// How far off a wall is, when that is told.
pub(crate) fn told_off(offsets: &SideOffsets, wall: &Wall) -> Option<f64> {
    let Reading::At(off) = wall.reading else {
        return None;
    };
    (is_off(off) && !is_inner(offsets, wall, off)).then_some(off)
}

/// The line of a wall that is off: how far, its size and its place.
fn wall_off(offsets: &SideOffsets, wall: &Wall) -> Option<String> {
    let off = told_off(offsets, wall)?;
    let [[x0, y0], [x1, y1]] = wall.ends;
    Some(format!(
        "WALL OFF {} {off:+.2} m: {:.1} m long, z {:.1} to {:.1}; x {:.1} to {:.1}, y {:.1} to {:.1}",
        SIDES[wall.side],
        wall.length(),
        wall.from_z,
        wall.to_z,
        x0.min(x1),
        x0.max(x1),
        y0.min(y1),
        y0.max(y1),
    ))
}

/// What the offsets of the walls against a neighbour say, one line for each answer: the points show
/// such a wall from inside, which excuses the thickness of a wall and no more, and no wall that
/// stands on the neighbour's ground.
pub(crate) fn by_neighbours(offsets: &SideOffsets) -> Vec<String> {
    let inner = "by a neighbour, so the points show the inner face: no reason to move the wall";
    let look = "by a neighbour: the wall may be off, or the points may be the neighbour's: settle it \
                by a photo";
    let told = |side: usize| {
        let is_look = |wall: &Wall| wall.by_neighbour && wall_off(offsets, wall).is_some();
        let mut walls = offsets.walls.iter().filter(|wall| wall.side == side);
        // a wall in place, seen from inside or not
        let is_right = matches!(
            offsets.of_side(side),
            Some((off, _)) if *INNER_M.end() < in_cm(off) && !is_off(off)
        );
        if offsets.over_line[side] && !is_right || walls.any(is_look) {
            return Some((SIDES[side], look));
        }
        let (off, wall) = offsets.of_side(side)?;
        is_inner(offsets, wall, off).then_some((SIDES[side], inner))
    };
    let sides: Vec<(&str, &str)> = (0..SIDES.len()).filter_map(told).collect();
    let line = |told: &str| {
        let of: Vec<&str> = sides.iter().filter(|s| s.1 == told).map(|s| s.0).collect();
        (!of.is_empty()).then(|| format!("  {}: {told}", of.join(", ")))
    };
    [inner, look].into_iter().filter_map(line).collect()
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
