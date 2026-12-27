//! A photo from above with the building's ground on it.

use super::canvas::{Canvas, Colour};
use super::plan::{BOUNDARY_DASHES, FOOTPRINT_DASHES, Plan};
use super::views::{Foot, Mark, tiled};
#[cfg(test)]
use super::views::{LEAST_WIDE, NORTH_WIDE};
use super::{BOUNDARY_COLOUR, Picture, WHITE};
use crate::Site;

/// Of the footprint, which on a photo has to be told from trees and roofs.
const BRIGHT: Colour = [57, 255, 20];
const LEAN: [&str; 2] = [
    "Tall roofs lean away from the footprint in the photo:",
    "judge form here, not position.",
];

/// The ground from the footprint's bounds to `margin` metres past them, each place in the colour the
/// photo has there, white where it has none. `title` says which photo it is.
pub fn over_photo(
    site: &Site,
    angle_deg: f64,
    margin: f64,
    title: &str,
    photo: impl Fn([f64; 2]) -> Option<[u8; 3]>,
) -> Picture {
    let [x0, y0, x1, y1] = site.footprint.bounds().unwrap_or_default();
    let bounds = [x0 - margin, y0 - margin, x1 + margin, y1 + margin];
    let boundary = site.boundary();
    let foot = Foot {
        lines: lines(&site.bid, title),
        legend: vec![
            (
                Mark::Dashes(FOOTPRINT_DASHES, 2.0, BRIGHT),
                "bright green: footprint as it is drawn, at the ground".to_owned(),
            ),
            (
                Mark::Dashes(BOUNDARY_DASHES, 2.0, BOUNDARY_COLOUR),
                "boundary: lots and footprint + 2 m".to_owned(),
            ),
        ],
        north: Some(angle_deg),
    };
    tiled(&[bounds], 0, &foot, |canvas, _, cell, scale| {
        let plan = Plan::new(cell, scale, bounds);
        canvas.within(plan.area, |canvas| {
            plan.cells(canvas, |place, _| photo(place));
            grid(canvas, &plan);
            // dark dashes are not seen on a dark roof without white under them
            for (width, colour) in [(4.0, WHITE), (2.0, BOUNDARY_COLOUR)] {
                for ring in boundary.rings() {
                    canvas.dashed(&plan.ring(&ring), BOUNDARY_DASHES, width, colour);
                }
            }
            for ring in site.footprint.rings() {
                canvas.dashed(&plan.ring(&ring), FOOTPRINT_DASHES, 2.5, BRIGHT);
            }
        });
        plan.frame(canvas, "aerial photo", "x", "y");
    })
}

/// Each short enough for the narrowest picture, with the arrow to the north beside it.
fn lines(bid: &str, title: &str) -> Vec<String> {
    let [lean, so] = LEAN;
    [bid, title, lean, so].map(str::to_owned).into()
}

/// Lines at the metres that are numbered, which let the photo through.
fn grid(canvas: &mut Canvas, plan: &Plan) {
    const STRONG: f64 = 0.35;
    let step = plan.step();
    let area = plan.area;
    for (_, x) in plan.along(0, step) {
        for y in area.y0..area.y1 {
            canvas.blend(x.floor() as i64, y, WHITE, STRONG);
        }
    }
    for (_, y) in plan.along(1, step) {
        for x in area.x0..area.x1 {
            canvas.blend(x, y.floor() as i64, WHITE, STRONG);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::MOST_PIXELS;
    use super::super::canvas::wide;
    use super::super::scenes::site;
    use super::*;

    #[test]
    fn no_line_runs_under_the_arrow_to_the_north() {
        let bid = "9fb2661c-0000-0000-0000-000000000000";
        let title = "City and County of San Francisco aerial, p2023_rgb8cm";
        for line in lines(bid, title) {
            assert!(8 + wide(&line) <= LEAST_WIDE - NORTH_WIDE, "{line}");
        }
    }

    #[test]
    fn each_place_has_the_photos_colour_and_the_footprint_is_on_it() {
        let site = site(&[]);
        // the box's plan, 20 m on a side, red where x is over 0
        let red = |[x, _]: [f64; 2]| (x > 0.0).then_some([200, 0, 0]);
        let picture = over_photo(&site, 0.0, 5.0, "made", red);
        assert!(picture.width.max(picture.height) <= MOST_PIXELS);
        let count = |colour: [u8; 3]| {
            let pixels = picture.rgb.as_chunks::<3>().0;
            pixels.iter().filter(|pixel| **pixel == colour).count() as f64
        };
        // half of the 30 m of the picture, less the lines on it
        let whole = (picture.width * picture.height) as f64;
        assert!((0.2..0.5).contains(&(count([200, 0, 0]) / whole)));
        assert!(count(BRIGHT) > 1000.0);
        assert!(count(BOUNDARY_COLOUR) > 1000.0);
    }
}
