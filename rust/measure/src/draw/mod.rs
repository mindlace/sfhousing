//! Pictures of the survey and the models: what an agent looks at to see where a model is wrong.
//!
//! What stands for the survey is dots, and what stands for a model is lines or a grey solid, so that
//! the two are told apart without their colours. Ground the survey has no point of is hatched.

mod camera;
mod canvas;
mod layout;
mod photo;
mod plan;
mod review;
mod sheet;
mod views;

#[cfg(test)]
mod placed;
#[cfg(test)]
#[path = "../../tests/scenes/mod.rs"]
mod scenes;

use crate::report::rounded;
use crate::{Cloud, Site, Triangle};
use canvas::Colour;

pub use photo::over_photo;
pub use review::{patch_half_m, patch_on_photo, patch_on_survey, street};
pub use sheet::{sheet, sheet_to_review};
pub use views::{roof, round_beside, round_the_building, sides, slices};

/// No picture is longer than this on a side: a model that looks at one scales a larger one down.
pub const MOST_PIXELS: usize = 1568;

/// The colour of a model's lines, darker than the survey's dots.
pub const MODEL_COLOUR: [u8; 3] = [176, 0, 20];
/// The colour of the line a building may not pass.
pub const BOUNDARY_COLOUR: [u8; 3] = [30, 30, 30];

const INK: Colour = [0, 0, 0];
const WHITE: Colour = [255, 255, 255];
/// Where a model's section or its shape from the side is.
const MODEL_TINT: Colour = [249, 222, 219];
const POINTS: Colour = [74, 134, 207];
const FAR_POINTS: Colour = [240, 190, 110];
const NEIGHBOURS_POINTS: Colour = [185, 185, 185];
/// Of points on nobody's ground, too far from the footprint to be the building's.
const NOBODYS_POINTS: Colour = [110, 110, 110];
/// Where a map has nothing to show: ground that is not the building's.
const NOT_LOOKED_AT: Colour = [233, 230, 219];
const FOOTPRINT: Colour = [42, 157, 58];
const NEIGHBOUR: Colour = [142, 68, 173];

/// Rows of red, green and blue, 8 bits each, the top row first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picture {
    pub width: usize,
    pub height: usize,
    pub rgb: Vec<u8>,
}

/// What there is to draw, all of it in the building's frame.
#[derive(Debug, Clone)]
pub struct Scene<'a> {
    pub bid: &'a str,
    /// The frame's turn: how far +x is anticlockwise from east.
    pub angle_deg: f64,
    pub site: &'a Site,
    /// Made with the model's outline (`plan_outline`), as a score's cloud is. Without it a part of the
    /// model past the footprint is on no ground of the building's: it is drawn, purple in the map of
    /// the differences, and is no difference with a number.
    pub cloud: &'a Cloud,
    /// Each shape and its name. The last is the model, which the plans and the sides show.
    pub shapes: Vec<(&'a str, &'a [Triangle])>,
}

impl<'a> Scene<'a> {
    fn model(&self) -> Option<&'a [Triangle]> {
        self.shapes.last().map(|(_, triangles)| *triangles)
    }
}

/// Six heights from the foot to the top, fewer when they are the same.
pub fn picture_heights(cloud: &Cloud) -> Vec<f64> {
    let first = (cloud.top * 0.03).max(3.0);
    let last = (cloud.top * 0.97).max(first);
    let mut heights: Vec<f64> = (0..6)
        .map(|k| rounded(first + (last - first) * f64::from(k) / 5.0, 1))
        .collect();
    heights.dedup();
    heights
}
