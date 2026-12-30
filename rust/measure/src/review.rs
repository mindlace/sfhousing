//! What a review is told of a model: where it and the points are apart, and what the points do not
//! tell. No error of the model is among it: whoever judged by those was often wrong.

use serde::Serialize;

use crate::differences::LEAST_TOP_M;
use crate::errors::{LEAST_Z_M, SIDES};
use crate::report::{Ends, by_neighbours, rounded, told_off};
use crate::{
    Cloud, Patch, Points, REVIEW_LIMITS, SideOffsets, Site, Support, Triangle, WallsAndRoofs,
    height_map, past_support, patches,
};

/// A model is not seen where the points are under this share of its height.
const UNSEEN_UNDER: f64 = 0.5;

#[derive(Debug, Clone, PartialEq)]
pub struct ToReview {
    /// Past `REVIEW_LIMITS`, the largest volume first.
    pub patches: Vec<Patch>,
    pub offsets: SideOffsets,
    pub walls_off: Vec<WallOff>,
    /// A number for each side, and what a side by a neighbour or under an eave means.
    pub by_side: String,
    pub notes: Vec<String>,
    pub no_line: Vec<NoLine>,
    /// What of the model no point was held to, and why.
    pub unmeasured: Option<String>,
    /// None when no wall stands so far past the footprint.
    pub past_support: Option<Support>,
    /// The share, 0 to 1, of the model's ground where the points have not half of its height.
    pub unseen: f64,
}

/// A wall whose points stand 0.3 m or more from it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WallOff {
    /// Which way it faces: one of `SIDES`.
    pub side: &'static str,
    /// Over 0 where the points stand outside it.
    pub off_m: f64,
    pub length_m: f64,
    /// From where to where, up.
    pub z: [f64; 2],
    /// x0, y0, x1, y1 of the wall.
    pub bounds: [f64; 4],
    pub by_neighbour: bool,
}

/// The walls of a side that the points say nothing of.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoLine {
    pub side: &'static str,
    pub without: usize,
    /// How many walls of the side were looked for.
    pub of: usize,
    /// Of those without, together.
    pub length_m: f64,
}

/// `cloud` is made with the model's outline, and `all` are the points it is of with the noise.
pub fn to_review(cloud: &Cloud, all: &Points, site: &Site, triangles: &[Triangle]) -> ToReview {
    let measured = WallsAndRoofs::of(cloud);
    let offsets = measured.side_offsets(triangles);
    let has_wall_points = !measured.wall.is_empty();
    drop(measured);
    let sides = |of: &dyn Fn(usize) -> Option<String>| (0..SIDES.len()).filter_map(of).collect();
    let by_side: Vec<String> = sides(&|side| {
        let told = match offsets.of_side(side) {
            Some((off, _)) => format!("{off:+.2}"),
            None => "none".to_owned(),
        };
        Some(format!("{} {told}", SIDES[side]))
    });
    let mut notes: Vec<String> = sides(&|side| {
        let under = offsets.under_eave(side)?;
        let side = SIDES[side];
        Some(format!(
            "{side}: a wall stands {:.2} m in under a roof's edge that is drawn right",
            under.abs()
        ))
    });
    notes.extend(
        by_neighbours(&offsets)
            .iter()
            .map(|told| told.trim().to_owned()),
    );
    ToReview {
        patches: patches(cloud, site, triangles, REVIEW_LIMITS),
        walls_off: walls_off(&offsets),
        by_side: by_side.join(", "),
        notes,
        no_line: no_line(&offsets),
        unmeasured: unmeasured(&Ends::of(triangles), has_wall_points),
        past_support: past_support(all, site, triangles),
        unseen: unseen(cloud, triangles),
        offsets,
    }
}

fn walls_off(offsets: &SideOffsets) -> Vec<WallOff> {
    let told = |wall: &crate::Wall| {
        let off = told_off(offsets, wall)?;
        let [[x0, y0], [x1, y1]] = wall.ends;
        let bounds = [x0.min(x1), y0.min(y1), x0.max(x1), y0.max(y1)];
        Some(WallOff {
            side: SIDES[wall.side],
            off_m: rounded(off, 2),
            length_m: rounded(wall.length(), 1),
            z: [wall.from_z, wall.to_z].map(|z| rounded(z, 1)),
            bounds: bounds.map(|along| rounded(along, 1)),
            by_neighbour: wall.by_neighbour,
        })
    };
    offsets.walls.iter().filter_map(told).collect()
}

fn no_line(offsets: &SideOffsets) -> Vec<NoLine> {
    let of_side = |(side, name): (usize, &&'static str)| {
        let [all, without] = offsets.looked_for(side);
        let long: f64 = without.iter().map(|wall| wall.length()).sum();
        (!without.is_empty()).then(|| NoLine {
            side: name,
            without: without.len(),
            of: all.len(),
            length_m: rounded(long, 1),
        })
    };
    SIDES.iter().enumerate().filter_map(of_side).collect()
}

fn unmeasured(ends: &Ends, has_wall_points: bool) -> Option<String> {
    let (what, end) = match ends.too_low() {
        (true, true) => ("the walls and roofs were", ends.walls.max(ends.roofs)),
        (true, false) => ("the walls were", ends.walls),
        (false, true) => ("the roofs were", ends.roofs),
        (false, false) => {
            return (!has_wall_points).then(|| {
                format!(
                    "the walls were not measured: the survey has no point on them over \
                     {LEAST_Z_M:.1} m"
                )
            });
        }
    };
    Some(format!(
        "{what} not measured: they end at z {end:.1}, and points count over {LEAST_Z_M:.1} m"
    ))
}

fn unseen(cloud: &Cloud, triangles: &[Triangle]) -> f64 {
    let model = height_map(&cloud.grid, triangles);
    let (mut all, mut without) = (0usize, 0usize);
    let own = cloud.mask.cells.iter().zip(&cloud.heights).zip(&model);
    for ((_, top), model) in own.filter(|((own, _), model)| **own && **model >= LEAST_TOP_M) {
        all += 1;
        without += usize::from(*top < UNSEEN_UNDER * model);
    }
    without as f64 / all.max(1) as f64
}
