//! A panel with metres along two sides, and the lines and cells that are drawn on it.

use super::canvas::{Canvas, Colour, LETTER, Rect, Spot, wide};
use super::{BOUNDARY_COLOUR, FOOTPRINT, INK, MODEL_COLOUR, NEIGHBOUR, WHITE};
use crate::Ground;

/// Pixels between a panel's parts.
const GAP: i64 = 6;
/// What a panel's title takes above it.
pub(super) const TITLE: i64 = LETTER + 3 * GAP;
/// What the metres take under it.
const UNDER: i64 = LETTER + GAP;
/// The metres between two numbers along a side; the first that leaves them apart is taken.
pub(super) const STEPS: [f64; 9] = [1.0, 2.0, 5.0, 10.0, 20.0, 50.0, 100.0, 200.0, 500.0];

pub(super) const FOOTPRINT_DASHES: &[f64] = &[10.0, 6.0];
pub(super) const NEIGHBOUR_DASHES: &[f64] = &[3.0, 6.0];
pub(super) const BOUNDARY_DASHES: &[f64] = &[18.0, 5.0, 3.0, 5.0];

/// Metres across and up: x0, y0, x1, y1.
pub(super) type Bounds = [f64; 4];

pub(super) fn size([x0, y0, x1, y1]: Bounds) -> [f64; 2] {
    [x1 - x0, y1 - y0]
}

/// What the metres up a panel take beside it.
fn beside([_, y0, _, y1]: Bounds) -> i64 {
    let number = |y: f64| format!("{y:.0}").len() as i64;
    number(y0).max(number(y1)) * LETTER + 2 * GAP
}

/// The most pixels a metre at which the bounds have room in a cell of a picture.
pub(super) fn scale_in(width: i64, height: i64, bounds: Bounds) -> f64 {
    let [across, up] = size(bounds);
    let width = (width - beside(bounds) - GAP) as f64 / across;
    let height = (height - TITLE - UNDER) as f64 / up;
    width.min(height).max(1e-3)
}

/// The pixels a panel takes at a scale, with its title and metres.
pub(super) fn panel_size(scale: f64, bounds: Bounds) -> [i64; 2] {
    let [across, up] = size(bounds).map(|side| (side * scale).ceil() as i64);
    [across + beside(bounds) + GAP, up + TITLE + UNDER]
}

/// Metres on pixels, across and up alike.
#[derive(Debug, Clone, Copy)]
pub(super) struct Plan {
    /// The pixels the metres are drawn on.
    pub area: Rect,
    /// The title stays in it: more than the panel, and with its colour bar.
    pub cell: Rect,
    bounds: Bounds,
    pub scale: f64,
}

impl Plan {
    /// A plan of the bounds in a cell, in its middle, with room for a title and the metres.
    pub fn new(cell: Rect, scale: f64, bounds: Bounds) -> Plan {
        let [across, up] = size(bounds).map(|side| ((side * scale) as i64).max(1));
        let [width, _] = panel_size(scale, bounds);
        let left = cell.x0 + beside(bounds) + ((cell.width() - width) / 2).max(0);
        Plan {
            area: Rect::sized(left, cell.y0 + TITLE, across, up),
            cell,
            bounds,
            scale,
        }
    }

    pub fn spot(&self, [x, y]: [f64; 2]) -> Spot {
        [
            self.area.x0 as f64 + (x - self.bounds[0]) * self.scale,
            self.area.y0 as f64 + (self.bounds[3] - y) * self.scale,
        ]
    }

    /// The place at a pixel's middle.
    pub fn place(&self, [x, y]: [i64; 2]) -> [f64; 2] {
        [
            self.bounds[0] + ((x - self.area.x0) as f64 + 0.5) / self.scale,
            self.bounds[3] - ((y - self.area.y0) as f64 + 0.5) / self.scale,
        ]
    }

    /// Metres between two numbers along a side.
    pub fn step(&self) -> f64 {
        let apart = 4.5 * LETTER as f64;
        let fits = |step: &&f64| **step * self.scale >= apart;
        *STEPS.iter().find(fits).unwrap_or(&STEPS[STEPS.len() - 1])
    }

    /// The whole steps along an axis, as a number and its pixel.
    pub fn along(&self, axis: usize, step: f64) -> Vec<(f64, f64)> {
        let [from, to] = [self.bounds[axis], self.bounds[axis + 2]];
        let count = ((to - from) / step) as i64 + 1;
        let first = (from / step).ceil() as i64;
        (first..first + count)
            .map(|k| k as f64 * step)
            .filter(|along| *along <= to)
            .map(|along| (along, self.spot([along; 2])[axis]))
            .collect()
    }

    /// Lines at every step, and finer ones between where they have room.
    pub fn rule(&self, canvas: &mut Canvas) {
        let step = self.step();
        let finer = if step >= 5.0 && step / 5.0 * self.scale >= 7.0 {
            step / 5.0
        } else {
            step
        };
        for (step, colour) in [(finer, [236; 3]), (step, [205; 3])] {
            for (_, x) in self.along(0, step) {
                let x = x.floor() as i64;
                canvas.fill(Rect::sized(x, self.area.y0, 1, self.area.height()), colour);
            }
            for (_, y) in self.along(1, step) {
                let y = y.floor() as i64;
                canvas.fill(Rect::sized(self.area.x0, y, self.area.width(), 1), colour);
            }
        }
    }

    /// Where the title starts, across: over its panel, and inside its cell.
    pub fn title_from(&self, title: &str) -> i64 {
        let Rect { x0, x1, .. } = self.area;
        let by_panel = x0.min(x1 - wide(title)).max(x0 - beside(self.bounds));
        by_panel.min(self.cell.x1 - wide(title)).max(self.cell.x0)
    }

    /// The panel's title, its frame and the metres along it.
    pub fn frame(&self, canvas: &mut Canvas, title: &str, across: &str, up: &str) {
        let Rect { x0, y0, x1, y1 } = self.area;
        canvas.text(self.title_from(title), y0 - LETTER - GAP, INK, title);
        for side in [
            Rect::sized(x0 - 1, y0 - 1, x1 - x0 + 2, 1),
            Rect::sized(x0 - 1, y1, x1 - x0 + 2, 1),
            Rect::sized(x0 - 1, y0 - 1, 1, y1 - y0 + 2),
            Rect::sized(x1, y0 - 1, 1, y1 - y0 + 2),
        ] {
            canvas.fill(side, INK);
        }
        let step = self.step();
        // the axes' names stand at the ends
        let named = x1 - wide(across);
        canvas.text(named, y1 + GAP, INK, across);
        for (along, x) in self.along(0, step) {
            let number = format!("{along:.0}");
            let start = x as i64 - wide(&number) / 2;
            canvas.fill(Rect::sized(x as i64, y1, 1, GAP - 1), INK);
            if start + wide(&number) + LETTER / 2 < named && start >= x0 - LETTER {
                canvas.text(start, y1 + GAP, INK, &number);
            }
        }
        canvas.text(x0 - GAP - wide(up), y0, INK, up);
        for (along, y) in self.along(1, step) {
            let number = format!("{along:.0}");
            let start = y as i64 - LETTER / 2;
            canvas.fill(Rect::sized(x0 - GAP + 1, y as i64, GAP - 1, 1), INK);
            if start >= y0 + LETTER + 4 && start + LETTER <= y1 + GAP {
                canvas.text(x0 - GAP - wide(&number), start, INK, &number);
            }
        }
    }

    /// The colour of each pixel by the place under it; none leaves it as it is.
    pub fn cells(
        &self,
        canvas: &mut Canvas,
        colour: impl Fn([f64; 2], [i64; 2]) -> Option<Colour>,
    ) {
        for at in self.area.pixels() {
            if let Some(colour) = colour(self.place(at), at) {
                canvas.put(at[0], at[1], colour);
            }
        }
    }

    pub fn ring(&self, places: &[[f64; 2]]) -> Vec<Spot> {
        places.iter().map(|at| self.spot(*at)).collect()
    }

    pub fn footprint(&self, canvas: &mut Canvas, ground: &Ground) {
        for ring in ground.rings() {
            canvas.dashed(&self.ring(&ring), FOOTPRINT_DASHES, 2.0, FOOTPRINT);
        }
    }

    pub fn neighbour(&self, canvas: &mut Canvas, ground: &Ground) {
        for ring in ground.rings() {
            canvas.dashed(&self.ring(&ring), NEIGHBOUR_DASHES, 3.0, NEIGHBOUR);
        }
    }

    pub fn boundary(&self, canvas: &mut Canvas, ground: &Ground) {
        for ring in ground.rings() {
            canvas.dashed(&self.ring(&ring), BOUNDARY_DASHES, 2.0, BOUNDARY_COLOUR);
        }
    }

    /// A model's lines, with white beside them: they are read on dots of any colour.
    pub fn model(&self, canvas: &mut Canvas, lines: &[[[f64; 2]; 2]], width: f64) {
        let ends: Vec<[Spot; 2]> = lines
            .iter()
            .map(|ends| ends.map(|at| self.spot(at)))
            .collect();
        for (width, colour) in [(width + 2.0, WHITE), (width, MODEL_COLOUR)] {
            for [a, b] in &ends {
                canvas.line(*a, *b, width, colour);
            }
        }
    }
}

/// An arrow to the north, for plans whose +x is `angle_deg` anticlockwise from east.
pub(super) fn north(canvas: &mut Canvas, middle: Spot, angle_deg: f64) {
    const REACH: f64 = 26.0;
    let (sin, cos) = (90.0 - angle_deg).to_radians().sin_cos();
    let ahead = |by: f64, aside: f64| {
        [
            middle[0] + by * cos - aside * sin,
            middle[1] - by * sin - aside * cos,
        ]
    };
    canvas.disc(middle, REACH, INK);
    canvas.disc(middle, REACH - 1.5, WHITE);
    let tip = ahead(REACH - 3.0, 0.0);
    canvas.line(middle, tip, 2.0, INK);
    for aside in [-6.0, 6.0] {
        canvas.line(tip, ahead(REACH - 13.0, aside), 2.0, INK);
    }
    let [x, y] = ahead(-10.0, 0.0).map(|along| along as i64 - LETTER / 2);
    canvas.text(x, y, INK, "N");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn north_is_to_the_left_of_an_x_that_points_north_of_east() {
        // +x at 0, 90, -90 and 30 degrees from east: north is up, right, left and 60 degrees up
        let half = 3f64.sqrt() / 2.0;
        for (angle, [x, y]) in [
            (0.0, [0.0, 1.0]),
            (90.0, [1.0, 0.0]),
            (-90.0, [-1.0, 0.0]),
            (30.0, [0.5, half]),
        ] {
            let mut canvas = Canvas::new(60, 60);
            north(&mut canvas, [30.0, 30.0], angle);
            let picture = canvas.picture();
            let ink = |by: f64| {
                let [x, y] = [30.0 + by * x, 30.0 - by * y].map(|along| along as usize);
                (0..9).any(|k| {
                    let [x, y] = [x + k % 3 - 1, y + k / 3 - 1];
                    picture.rgb[3 * (y * 60 + x)] < 60
                })
            };
            assert!((3..22).all(|by| ink(f64::from(by))), "{angle}");
            // the letter is at the other end, and past it nothing
            assert!(!ink(-21.0), "{angle}");
        }
    }

    #[test]
    fn a_place_is_at_its_pixel_and_back() {
        let bounds = [-10.0, -20.0, 30.0, 40.0];
        let cell = Rect::sized(100, 50, 400, 500);
        let scale = scale_in(cell.width(), cell.height(), bounds);
        let plan = Plan::new(cell, scale, bounds);
        let area = plan.area;
        assert!(area.x0 >= cell.x0 && area.x1 <= cell.x1 && area.y1 <= cell.y1);
        let [x, y] = plan.spot([-10.0, 40.0]);
        assert!((x - area.x0 as f64).abs() < 1e-9 && (y - area.y0 as f64).abs() < 1e-9);
        let [x, y] = plan.spot(plan.place([area.x0 + 7, area.y0 + 9]));
        assert!((x - area.x0 as f64 - 7.5).abs() < 1e-9 && (y - area.y0 as f64 - 9.5).abs() < 1e-9);
    }

    #[test]
    fn the_metres_are_numbered_at_whole_steps_and_apart() {
        for scale in [0.3, 2.0, 9.0, 40.0] {
            let plan = Plan::new(Rect::sized(0, 0, 900, 900), scale, [-7.3, -7.3, 21.0, 21.0]);
            let step = plan.step();
            assert!(step * scale >= 4.0 * LETTER as f64);
            for (along, _) in plan.along(0, step) {
                assert_eq!(along % step, 0.0);
                assert!((-7.3..=21.0).contains(&along));
            }
        }
    }
}
