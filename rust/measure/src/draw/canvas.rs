//! What a picture is drawn on: discs, lines and letters on rows of pixels.

use font8x8::legacy::BASIC_LEGACY;

use super::Picture;

pub(super) type Colour = [u8; 3];
/// A place on the picture in pixels, from its top left corner; a pixel's middle is at halves.
pub(super) type Spot = [f64; 2];

/// The pixels a letter is wide and high, at the size every text has: twice the font's.
pub(super) const LETTER: i64 = 16;
const FONT: i64 = 8;

/// Pixels from the first column and row up to, not with, the last.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Rect {
    pub x0: i64,
    pub y0: i64,
    pub x1: i64,
    pub y1: i64,
}

impl Rect {
    pub fn sized(x0: i64, y0: i64, width: i64, height: i64) -> Rect {
        let [x1, y1] = [x0 + width.max(0), y0 + height.max(0)];
        Rect { x0, y0, x1, y1 }
    }

    pub fn width(&self) -> i64 {
        self.x1 - self.x0
    }

    pub fn height(&self) -> i64 {
        self.y1 - self.y0
    }

    /// Every pixel in it, row by row.
    pub fn pixels(self) -> impl Iterator<Item = [i64; 2]> {
        (self.y0..self.y1).flat_map(move |y| (self.x0..self.x1).map(move |x| [x, y]))
    }

    fn and(&self, other: &Rect) -> Rect {
        Rect {
            x0: self.x0.max(other.x0),
            y0: self.y0.max(other.y0),
            x1: self.x1.min(other.x1),
            y1: self.y1.min(other.y1),
        }
    }
}

pub(super) struct Canvas {
    width: i64,
    height: i64,
    rgb: Vec<u8>,
    /// Nothing is drawn outside.
    clip: Rect,
}

impl Canvas {
    pub fn new(width: i64, height: i64) -> Canvas {
        Canvas {
            width,
            height,
            rgb: vec![255; (3 * width * height) as usize],
            clip: Rect::sized(0, 0, width, height),
        }
    }

    pub fn picture(self) -> Picture {
        Picture {
            width: self.width as usize,
            height: self.height as usize,
            rgb: self.rgb,
        }
    }

    /// Draws with nothing outside the part changed.
    pub fn within(&mut self, part: Rect, draw: impl FnOnce(&mut Canvas)) {
        let whole = self.clip;
        self.clip = whole.and(&part);
        draw(self);
        self.clip = whole;
    }

    pub fn put(&mut self, x: i64, y: i64, colour: Colour) {
        self.blend(x, y, colour, 1.0);
    }

    /// The colour over what is there, `share` of it, 0 to 1.
    pub fn blend(&mut self, x: i64, y: i64, colour: Colour, share: f64) {
        let clip = &self.clip;
        if x < clip.x0 || x >= clip.x1 || y < clip.y0 || y >= clip.y1 {
            return;
        }
        let start = 3 * (y * self.width + x) as usize;
        for (under, over) in self.rgb[start..start + 3].iter_mut().zip(colour) {
            *under = mixed(*under, over, share);
        }
    }

    pub fn fill(&mut self, part: Rect, colour: Colour) {
        for [x, y] in part.and(&self.clip).pixels() {
            self.put(x, y, colour);
        }
    }

    pub fn disc(&mut self, at: Spot, radius: f64, colour: Colour) {
        let reach = radius + 1.0;
        let [x, y] = at;
        if !self.is_near(at, reach) {
            return;
        }
        for py in (y - reach).floor() as i64..=(y + reach) as i64 {
            for px in (x - reach).floor() as i64..=(x + reach) as i64 {
                let away = (px as f64 + 0.5 - x).hypot(py as f64 + 0.5 - y);
                self.cover(px, py, colour, radius - away, 1.0);
            }
        }
    }

    /// A square dot, for the many points of a survey.
    pub fn dot(&mut self, [x, y]: Spot, size: i64, colour: Colour) {
        if !self.is_near([x, y], size as f64) {
            return;
        }
        let start = |along: f64| (along - (size - 1) as f64 / 2.0).floor() as i64;
        let (x, y) = (start(x), start(y));
        for py in y..y + size {
            for px in x..x + size {
                self.put(px, py, colour);
            }
        }
    }

    /// Whether anything so far about the place may be drawn; false for no number.
    fn is_near(&self, [x, y]: Spot, reach: f64) -> bool {
        let clip = &self.clip;
        x + reach >= clip.x0 as f64
            && x - reach <= clip.x1 as f64
            && y + reach >= clip.y0 as f64
            && y - reach <= clip.y1 as f64
    }

    /// The colour, `strong` of it, on a pixel whose middle lies `inside` pixels within a shape's edge.
    fn cover(&mut self, x: i64, y: i64, colour: Colour, inside: f64, strong: f64) {
        let share = (inside + 0.5).clamp(0.0, 1.0);
        if share > 0.0 {
            self.blend(x, y, colour, share * strong);
        }
    }

    pub fn line(&mut self, a: Spot, b: Spot, width: f64, colour: Colour) {
        self.faint_line(a, b, width, colour, 1.0);
    }

    /// A line one pixel wide, each pixel of it the whole colour wherever it lies between two.
    pub fn thin_line(&mut self, a: Spot, b: Spot, colour: Colour) {
        let Some([a, b]) = self.clipped(a, b, 1.0) else {
            return;
        };
        let along = [b[0] - a[0], b[1] - a[1]];
        let count = along[0].abs().max(along[1].abs()).ceil().max(1.0);
        for k in 0..=count as i64 {
            let [x, y] = [0, 1].map(|axis| a[axis] + k as f64 / count * along[axis]);
            self.put(x.floor() as i64, y.floor() as i64, colour);
        }
    }

    /// A line that lets what is under it through, `strong` of it the line's, 0 to 1.
    pub fn faint_line(&mut self, a: Spot, b: Spot, width: f64, colour: Colour, strong: f64) {
        let half = width / 2.0;
        let reach = half + 1.0;
        let Some([a, b]) = self.clipped(a, b, reach) else {
            return;
        };
        let along = [b[0] - a[0], b[1] - a[1]];
        let long = along[0].hypot(along[1]);
        let clip = self.clip;
        let first = (a[1].min(b[1]) - reach).floor().max(clip.y0 as f64) as i64;
        let last = ((a[1].max(b[1]) + reach) as i64).min(clip.y1 - 1);
        for py in first..=last {
            let y = py as f64 + 0.5;
            let [mut from, mut to] = [a[0].min(b[0]) - reach, a[0].max(b[0]) + reach];
            if along[1].abs() > 1e-9 {
                // where the row crosses the strip along the line
                let middle = a[0] + (y - a[1]) * along[0] / along[1];
                let side = reach * long / along[1].abs();
                (from, to) = (from.max(middle - side), to.min(middle + side));
            }
            for px in from.floor() as i64..=to.ceil() as i64 {
                let x = px as f64 + 0.5;
                let share = if long > 0.0 {
                    ((x - a[0]) * along[0] + (y - a[1]) * along[1]) / (long * long)
                } else {
                    0.0
                };
                let share = share.clamp(0.0, 1.0);
                let away = (x - a[0] - share * along[0]).hypot(y - a[1] - share * along[1]);
                self.cover(px, py, colour, half - away, strong);
            }
        }
    }

    /// The part of a line that is at most `reach` outside what is drawn (Liang and Barsky).
    fn clipped(&self, a: Spot, b: Spot, reach: f64) -> Option<[Spot; 2]> {
        let along = [b[0] - a[0], b[1] - a[1]];
        if !along.iter().chain(&a).all(|n| n.is_finite()) {
            return None;
        }
        let low = [self.clip.x0 as f64 - reach, self.clip.y0 as f64 - reach];
        let high = [self.clip.x1 as f64 + reach, self.clip.y1 as f64 + reach];
        let (mut from, mut to) = (0.0f64, 1.0f64);
        for k in 0..2 {
            if along[k] == 0.0 {
                if a[k] < low[k] || a[k] > high[k] {
                    return None;
                }
                continue;
            }
            let [near, far] = [low[k], high[k]].map(|side| (side - a[k]) / along[k]);
            from = from.max(near.min(far));
            to = to.min(near.max(far));
        }
        let at = |share: f64| [a[0] + share * along[0], a[1] + share * along[1]];
        (from <= to).then(|| [at(from), at(to)])
    }

    /// A line from place to place in dashes: so many pixels drawn, so many not, and so on.
    pub fn dashed(&mut self, places: &[Spot], dashes: &[f64], width: f64, colour: Colour) {
        let whole: f64 = dashes.iter().sum();
        let mut gone = 0.0;
        for [a, b] in places.array_windows::<2>() {
            let long = (b[0] - a[0]).hypot(b[1] - a[1]);
            let clip = self.clipped(*a, *b, width);
            if let Some([from, to]) = clip.filter(|_| long > 0.0) {
                let share = |at: Spot| (at[0] - a[0]).hypot(at[1] - a[1]) / long;
                let (from, to) = (share(from) * long, share(to) * long);
                // the dash that is under way where the line comes into the picture
                let mut start = ((gone + from) / whole).floor() * whole - gone;
                while start < to {
                    for (k, dash) in dashes.iter().enumerate() {
                        let [p, q] = [start.max(from), (start + dash).min(to)];
                        if k % 2 == 0 && p < q {
                            let at = |by: f64| {
                                [0, 1].map(|axis| a[axis] + by / long * (b[axis] - a[axis]))
                            };
                            self.line(at(p), at(q), width, colour);
                        }
                        start += dash;
                    }
                }
            }
            gone += long;
        }
    }

    /// Text from its top left corner.
    pub fn text(&mut self, x: i64, y: i64, colour: Colour, text: &str) {
        let scale = LETTER / FONT;
        for (k, letter) in text.chars().enumerate() {
            let glyph = BASIC_LEGACY.get(letter as usize);
            let glyph = glyph.unwrap_or(&BASIC_LEGACY['?' as usize]);
            let left = x + k as i64 * LETTER;
            for [px, py] in Rect::sized(0, 0, LETTER, LETTER).pixels() {
                // the lowest bit is the leftmost
                if glyph[(py / scale) as usize] >> (px / scale) & 1 == 1 {
                    self.put(left + px, y + py, colour);
                }
            }
        }
    }
}

/// The pixels a text is wide.
pub(super) fn wide(text: &str) -> i64 {
    text.chars().count() as i64 * LETTER
}

fn mixed(under: u8, over: u8, share: f64) -> u8 {
    (f64::from(under) + share * (f64::from(over) - f64::from(under))).round() as u8
}

/// A colour between two, `share` of the second.
pub(super) fn between(a: Colour, b: Colour, share: f64) -> Colour {
    [0, 1, 2].map(|k| mixed(a[k], b[k], share))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drawn(canvas: &Canvas) -> Vec<[i64; 2]> {
        let all = Rect::sized(0, 0, canvas.width, canvas.height).pixels();
        let ink = |at: &[i64; 2]| canvas.rgb[3 * (at[1] * canvas.width + at[0]) as usize] < 128;
        all.filter(ink).collect()
    }

    const INK: Colour = [0, 0, 0];

    #[test]
    fn a_line_has_its_width_and_its_ends() {
        let mut canvas = Canvas::new(20, 10);
        canvas.line([2.0, 5.0], [12.0, 5.0], 2.0, INK);
        let found = drawn(&canvas);
        assert!(found.contains(&[5, 4]) && found.contains(&[5, 5]));
        assert!(!found.contains(&[5, 3]) && !found.contains(&[5, 6]));
        assert!(found.iter().all(|[x, _]| (1..=12).contains(x)));
        // the same place twice is a dot
        let mut canvas = Canvas::new(20, 10);
        canvas.line([5.0, 5.0], [5.0, 5.0], 2.0, INK);
        assert_eq!(drawn(&canvas).len(), 4);
    }

    #[test]
    fn a_thin_line_is_not_paler_between_two_pixels() {
        for y in [5.0, 5.3, 5.5, 5.99] {
            let mut canvas = Canvas::new(20, 10);
            canvas.thin_line([2.0, y], [12.0, y], INK);
            let row: Vec<_> = (2..=12).map(|x| [x, 5]).collect();
            assert_eq!(drawn(&canvas), row);
            assert_eq!(canvas.rgb[3 * (5 * 20 + 7)], 0);
        }
    }

    #[test]
    fn a_line_from_far_off_is_drawn_where_it_crosses_and_no_number_is_not() {
        let mut canvas = Canvas::new(20, 20);
        canvas.line([-1e9, -1e9], [1e9, 1e9], 1.0, INK);
        let found = drawn(&canvas);
        assert!((0..20).all(|k| found.contains(&[k, k])), "{found:?}");
        let mut canvas = Canvas::new(20, 20);
        canvas.line([f64::NAN, 0.0], [5.0, 5.0], 1.0, INK);
        canvas.line([0.0, 0.0], [f64::INFINITY, 5.0], 1.0, INK);
        canvas.disc([f64::NAN, 5.0], 3.0, INK);
        canvas.dot([5.0, f64::NAN], 3, INK);
        assert!(drawn(&canvas).is_empty());
    }

    #[test]
    fn dashes_go_on_round_a_corner_and_from_outside() {
        let mut canvas = Canvas::new(40, 40);
        let round = [[0.0, 5.0], [15.0, 5.0], [15.0, 40.0]];
        canvas.dashed(&round, &[10.0, 10.0], 2.0, INK);
        let found = drawn(&canvas);
        assert!(found.contains(&[5, 5]) && !found.contains(&[13, 5]));
        // 5 pixels past the corner the next dash starts
        assert!(!found.contains(&[15, 7]) && found.contains(&[15, 12]));
        let mut canvas = Canvas::new(40, 40);
        canvas.dashed(&[[-1000.0, 5.0], [1000.0, 5.0]], &[10.0, 10.0], 2.0, INK);
        let found = drawn(&canvas);
        assert!(found.contains(&[5, 5]) && !found.contains(&[15, 5]) && found.contains(&[25, 5]));
    }

    #[test]
    fn nothing_is_drawn_outside_the_part() {
        let mut canvas = Canvas::new(40, 40);
        let part = Rect::sized(10, 10, 10, 10);
        canvas.within(part, |canvas| {
            canvas.text(0, 8, INK, "MMMM");
            canvas.disc([20.0, 20.0], 8.0, INK);
            canvas.fill(Rect::sized(0, 0, 40, 12), INK);
        });
        let found = drawn(&canvas);
        assert!(!found.is_empty());
        assert!(
            found
                .iter()
                .all(|at| at.iter().all(|k| (10..20).contains(k)))
        );
    }

    #[test]
    fn a_letter_is_read_from_the_left() {
        let mut canvas = Canvas::new(16, 16);
        canvas.text(0, 0, INK, "L");
        let left = drawn(&canvas).iter().filter(|[x, _]| *x < 8).count();
        assert!(2 * left > drawn(&canvas).len(), "{left}");
    }
}
