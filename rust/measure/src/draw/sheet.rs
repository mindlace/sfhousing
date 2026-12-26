//! One picture with all an agent has to look at first.

use super::canvas::{Canvas, Rect};
use super::plan::{TITLE, scale_in};
use super::views::{
    BAR, Foot, Legend, Mark, Ready, SIDES, Shown, legend_of_ground, legend_of_maps,
    legend_of_missed, legend_of_model, legend_of_unsure, number,
};
use super::{FAR_POINTS, OTHER_POINTS, POINTS, Picture, Scene};
use crate::Difference;

/// Pixels on each side.
const SIDE: i64 = 1560;
/// The shares of the building's top the slices are at, and the least height of one, m.
const SLICES: [f64; 3] = [0.15, 0.45, 0.8];
const LEAST_SLICE_M: f64 = 1.5;
/// The points a slice shows are this near its height, m.
const HALF_M: f64 = 1.0;
/// The differences that are numbered on the maps and told in the foot.
const MOST_NUMBERED: usize = 9;
const TOLD_A_LINE: usize = 3;

/// The survey's tops and those less the model's; the two sides; three slices and the points on the
/// model. `differences` are numbered from 1 on both maps and told in the foot, the first nine of them.
pub fn sheet(scene: &Scene, differences: &[Difference]) -> Picture {
    let ready = Ready::new(scene);
    let relief = ready.relief();
    let numbered = &differences[..differences.len().min(MOST_NUMBERED)];
    let mut lines = ready.told();
    if let Some(last) = lines.last_mut().filter(|_| !scene.shapes.is_empty()) {
        let count = match (numbered.len(), differences.len()) {
            (0, _) => "none".to_owned(),
            (few, all) if few < all => format!("{few} of {all}"),
            (few, _) => few.to_string(),
        };
        last.push_str(&format!("; differences numbered on the maps: {count}"));
    }
    lines.extend(told(numbered));
    let mut legend: Legend = vec![
        (Mark::Dots(POINTS), "blue dots: lidar points".to_owned()),
        (
            Mark::Dots(FAR_POINTS),
            "orange dots: far half, in the sides".to_owned(),
        ),
        (
            Mark::Dots(OTHER_POINTS),
            "grey dots: not its points".to_owned(),
        ),
    ];
    if let Some((_, model)) = scene.shapes.last()
        && !model.is_empty()
    {
        let (mark, text) = legend_of_model();
        legend.push((mark, format!("{text}, pink inside it")));
        legend.push(legend_of_unsure());
        legend.push(legend_of_missed());
    }
    legend.extend(legend_of_maps(&ready, &relief));
    legend.extend(legend_of_ground(&ready));
    let foot = Foot { lines, legend };
    let room = SIDE - foot.height(SIDE);

    // the sides side by side, each as wide as its metres
    let sides = SIDES.map(|side| ready.side_bounds(side));
    let wide = sides.map(|bounds| bounds[2] - bounds[0]);
    let split = SIDE as f64 * (wide[0] + 6.0) / (wide[0] + wide[1] + 12.0);
    let widths = [split as i64, SIDE - split as i64];
    let half = SIDE / 2;
    let quarter = SIDE / 4;
    let scales = |[top, middle, bottom]: [i64; 3]| {
        let [a, b] = [0, 1].map(|k| scale_in(widths[k], middle, sides[k]));
        [
            scale_in(half - BAR, top, ready.plan),
            a.min(b),
            scale_in(quarter, bottom, ready.plan),
        ]
    };
    let rows = rows(room, |rows| {
        scales(rows).iter().map(|scale| scale.ln()).sum()
    });
    let [of_maps, of_sides, of_slices] = scales(rows);

    let mut canvas = Canvas::new(SIDE, SIDE);
    let left = Rect::sized(0, 0, half, rows[0]);
    let right = Rect::sized(half, 0, half, rows[0]);
    let plan = ready.heights(&mut canvas, left, of_maps, &relief, None);
    number(&mut canvas, &plan, &ready, numbered);
    ready.north(&mut canvas, &plan);
    if let Some(plan) = ready.apart(&mut canvas, right, of_maps, &relief) {
        number(&mut canvas, &plan, &ready, numbered);
    }

    let mut x = 0;
    for (side, width) in SIDES.into_iter().zip(widths) {
        let cell = Rect::sized(x, rows[0], width, rows[1]);
        ready.side(&mut canvas, cell, of_sides, side);
        x += width;
    }

    let y = rows[0] + rows[1];
    let top = scene.cloud.top;
    for (k, share) in SLICES.into_iter().enumerate() {
        let cell = Rect::sized(k as i64 * quarter, y, quarter, rows[2]);
        let z = (top * share).max(LEAST_SLICE_M);
        ready.slice(&mut canvas, cell, of_slices, z, HALF_M);
    }
    let cell = Rect::sized(3 * quarter + 8, y, quarter - 12, rows[2] - 4);
    let (shown, title) = match scene.shapes.last() {
        Some((name, model)) => (Shown::Both(model), format!("points on {name}")),
        None => (Shown::Points, "points".to_owned()),
    };
    canvas.within(cell, |canvas| {
        ready.solid(canvas, cell, 0, shown, &title, None);
    });
    foot.draw(&mut canvas, SIDE, room + 10);
    canvas.picture()
}

/// The rows' heights in pixels for which `worth` is the most.
fn rows(room: i64, worth: impl Fn([i64; 3]) -> f64) -> [i64; 3] {
    const PARTS: i64 = 40;
    const LEAST: i64 = 8;
    let part = |parts: i64| room * parts / PARTS;
    let mut best = ([room / 3; 3], f64::NEG_INFINITY);
    for top in LEAST..=PARTS - 2 * LEAST {
        for middle in LEAST..=PARTS - LEAST - top {
            let rows = [part(top), part(middle), room - part(top) - part(middle)];
            let found = worth(rows);
            if found > best.1 {
                best = (rows, found);
            }
        }
    }
    debug_assert!(best.0.iter().all(|row| *row > TITLE));
    best.0
}

/// What the numbered differences are, a few words each.
fn told(numbered: &[Difference]) -> Vec<String> {
    let few_words = |(k, difference): (usize, &Difference)| {
        let kind = if difference.missing {
            "MISSING"
        } else {
            "EXTRA"
        };
        let by = (difference.survey_top - difference.model_top).abs();
        format!("{} {kind} {:.0} m2 by {by:.1} m", k + 1, difference.area_m2)
    };
    let told: Vec<String> = numbered.iter().enumerate().map(few_words).collect();
    told.chunks(TOLD_A_LINE).map(|few| few.join("; ")).collect()
}
