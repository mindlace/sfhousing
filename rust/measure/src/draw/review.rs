//! What a review has besides the maker's pictures: the building from its four sides near the ground,
//! and each place where the model and the points are apart, on the survey and on a photo.

use super::camera::Camera;
use super::canvas::{Canvas, Colour, LETTER, Rect, between, wide};
use super::views::{Foot, LEAST_WIDE, Ready, height_colour, legend_of_heights};
use super::views::{Legend, Mark};
use super::{INK, MOST_PIXELS, Picture, Scene, WHITE};
use crate::report::rounded;
use crate::{CELL_M, Patch, Triangle, height_map};

/// How far the eye is over the horizon, in degrees: a street's walls, and just the roofs' edges.
const STREET_TILT: f64 = 5.0;
/// Where the eye is, and the camera's bearing from there.
const FROM: [(&str, f64); 4] = [("-y", 0.0), ("+x", 90.0), ("+y", 180.0), ("-x", 270.0)];
/// The two shapes in full light: the model warm, today's cold.
const MODEL_SURFACE: [f64; 3] = [236.0, 214.0, 178.0];
const TODAY_SURFACE: [f64; 3] = [176.0, 206.0, 234.0];
const GROUND: Colour = [150, 150, 150];
/// Metres drawn past the building and its shapes.
const MARGIN_M: f64 = 2.0;
/// The building's points count over this height, m.
const LEAST_Z_M: f64 = 2.5;
/// Pixels over a row for its name and those of its columns, and between two columns.
const ROW_HEAD: i64 = 2 * LETTER + 14;
const GAP: i64 = 12;

/// Pixels along a side of a patch's picture.
const CROP: usize = 640;
/// The least and the shape's share that is shown to each side of a patch's middle.
const LEAST_HALF_M: f64 = 12.0;
const HALF_OF_LONGER: f64 = 0.9;
/// Pixels of the line round a patch, outside it.
const LINE: usize = 3;
const RED: Colour = [255, 0, 0];
/// The colours end at this many times the highest top.
const OVER_TOP: f64 = 1.05;

/// The points, the model and what is drawn today, a row each, from the four sides near the ground.
pub fn street(scene: &Scene) -> Picture {
    let ready = Ready::new(scene);
    let ([x0, y0, x1, y1], [low, high]) = bounds(&ready);
    let [across, away] = [x1 - x0, y1 - y0];
    let model = scene.shapes.last();
    let others = scene.shapes.iter().rev().skip(1);
    let rows = 1 + scene.shapes.len();
    let mut legend: Legend = vec![legend_of_heights()];
    let surface = |full: [f64; 3], text: &str| {
        let mark = if full == MODEL_SURFACE {
            Mark::Cells(|_| MODEL_SURFACE.map(|part| part as u8))
        } else {
            Mark::Cells(|_| TODAY_SURFACE.map(|part| part as u8))
        };
        (mark, text.to_owned())
    };
    if model.is_some() {
        legend.push(surface(MODEL_SURFACE, "sand: the model"));
    }
    if rows > 2 {
        legend.push(surface(TODAY_SURFACE, "blue: what is drawn today"));
    }
    let foot = Foot {
        lines: ready.told(),
        legend,
        north: None,
    };

    let most = MOST_PIXELS as i64;
    let columns = FROM.len() as i64;
    let wide_m = [across, away, across, away];
    let (rise, flat) = STREET_TILT.to_radians().sin_cos();
    // the ground seen from a little above runs up the picture
    let tall_m = (high - low) * flat + across.max(away) * rise;
    let room = (most - foot.height(LEAST_WIDE) - 10) / rows as i64 - ROW_HEAD;
    let scale = ((most - columns * GAP) as f64 / wide_m.iter().sum::<f64>())
        .min(room.max(1) as f64 / tall_m)
        .max(1e-3);
    let own = wide_m.map(|metres| (metres * scale) as i64);
    let width = (own.iter().sum::<i64>() + columns * GAP).clamp(LEAST_WIDE, most);
    let spare = (width - own.iter().sum::<i64>()) / columns;
    let tall = (tall_m * scale) as i64;
    let below = rows as i64 * (tall + ROW_HEAD);
    let mut canvas = Canvas::new(width, below + 10 + foot.height(width));

    let shapes = model.map(|model| (model, MODEL_SURFACE)).into_iter();
    let shapes = shapes.chain(others.map(|other| (other, TODAY_SURFACE)));
    let shapes: Vec<_> = shapes.collect();
    let middle = [(x0 + x1) / 2.0, (y0 + y1) / 2.0, (low + high) / 2.0];
    let mut left = 0;
    for ((from, bearing), own) in FROM.iter().zip(own) {
        let cell = own + spare;
        let size = [cell.max(1), tall.max(1)];
        let camera = Camera::new(
            *bearing,
            STREET_TILT,
            scale,
            size.map(|side| side as usize),
            middle,
        );
        for row in 0..rows {
            let head = row as i64 * (tall + ROW_HEAD);
            let area = Rect::sized(left, head + ROW_HEAD, size[0], size[1]);
            let name = format!("from {from}");
            let name = if wide(&name) < cell { &name } else { *from };
            let start = left + (cell - wide(name)) / 2;
            canvas.text(start.max(0), head + LETTER + 10, INK, name);
            if left == 0 {
                let told = match row.checked_sub(1).map(|k| shapes[k].0) {
                    None => "lidar points",
                    Some((name, _)) => name,
                };
                canvas.text(8, head + 4, INK, told);
                canvas.fill(Rect::sized(0, head, width, 1), GROUND);
            }
            let ground = camera.see([middle[0], middle[1], 0.0]).at[1] as i64;
            canvas.fill(Rect::sized(area.x0, area.y0 + ground, size[0], 1), GROUND);
            canvas.within(area, |canvas| match row.checked_sub(1) {
                None => points(canvas, area, &camera, &ready),
                Some(k) => {
                    let ((_, shape), full) = shapes[k];
                    let colours = camera.shaded_in(full, shape, &camera.surface(shape));
                    for (at, colour) in area.pixels().zip(colours) {
                        if let Some(colour) = colour {
                            canvas.put(at[0], at[1], colour);
                        }
                    }
                }
            });
        }
        left += cell;
    }
    foot.draw(&mut canvas, width, below + 10);
    canvas.picture()
}

/// The building's points, the nearest at each pixel.
fn points(canvas: &mut Canvas, area: Rect, camera: &Camera, ready: &Ready) {
    let top = ready.scene.cloud.top.max(1.0);
    let dots = camera.nearest(ready.own_points(0.0).step_by(ready.every()), 0.0);
    for dot in dots {
        let [x, y] = dot.at.map(|along| along as f64 + 0.5);
        let spot = [area.x0 as f64 + x, area.y0 as f64 + y];
        canvas.dot(spot, 2, height_colour(dot.z / top));
    }
}

/// The ground and the heights that a view from the street has in it: the footprint, what the points
/// have of the building, and the shapes. Without the empty ground that is looked at beside them.
fn bounds(ready: &Ready) -> ([f64; 4], [f64; 2]) {
    let Scene { cloud, site, .. } = ready.scene;
    let plan = cloud.grid.outline(&cloud.plan(LEAST_Z_M), 0.5);
    let grounds = [site.footprint.bounds(), plan.bounds()];
    let corners = || ready.scene.shapes.iter().flat_map(|(_, shape)| *shape);
    let corners = || corners().flatten();
    let own = grounds.into_iter().flatten();
    let own = own.chain(corners().map(|[x, y, _]| [*x, *y, *x, *y]));
    let own = own.reduce(|a, b| {
        [
            a[0].min(b[0]),
            a[1].min(b[1]),
            a[2].max(b[2]),
            a[3].max(b[3]),
        ]
    });
    let [x0, y0, x1, y1] = own.unwrap_or([0.0, 0.0, 1.0, 1.0]);
    // no further than any picture of the building goes
    let [low_x, low_y, high_x, high_y] = ready.plan;
    let highest = corners().map(|corner| corner[2]).fold(cloud.top, f64::max);
    let [low, high] = ready.rise;
    (
        [
            (x0 - MARGIN_M).max(low_x),
            (y0 - MARGIN_M).max(low_y),
            (x1 + MARGIN_M).min(high_x),
            (y1 + MARGIN_M).min(high_y),
        ],
        [low, (highest * 1.02 + 1.0).min(high)],
    )
}

/// The middle of the patch's cells, and how far its pictures go to each side of it.
fn crop(scene: &Scene, patch: &Patch) -> ([f64; 2], f64) {
    let grid = &scene.cloud.grid;
    let count = patch.cells.len().max(1) as f64;
    let (mut sum, mut low, mut high) = ([0.0; 2], [usize::MAX; 2], [0; 2]);
    for (row, column) in &patch.cells {
        for (k, along) in [*column, *row].into_iter().enumerate() {
            sum[k] += along as f64;
            low[k] = low[k].min(along);
            high[k] = high[k].max(along);
        }
    }
    let longer = (0..2).map(|k| high[k].saturating_sub(low[k])).max();
    let longer = longer.unwrap_or(0) as f64 * CELL_M;
    let at = |start: f64, k: usize| start + (sum[k] / count + 0.5) * CELL_M;
    (
        [at(grid.x0, 0), at(grid.y0, 1)],
        LEAST_HALF_M.max(HALF_OF_LONGER * longer),
    )
}

/// How far a patch's pictures reach past the footprint's bounds, m: the ground a photo has to have.
pub fn patch_half_m(scene: &Scene, patch: &Patch) -> f64 {
    let ([x, y], half) = crop(scene, patch);
    let [x0, y0, x1, y1] = scene.site.footprint.bounds().unwrap_or_default();
    let past = (x0 - x).max(x - x1).max(y0 - y).max(y - y1);
    rounded((past + half).max(0.0), 1) + 0.1
}

/// A patch from above in its surroundings, each place in the colour that is given for it.
fn cropped(scene: &Scene, patch: &Patch, colour: impl Fn([f64; 2]) -> Option<Colour>) -> Picture {
    let grid = &scene.cloud.grid;
    let ([x, y], half) = crop(scene, patch);
    let place = |across: usize, down: usize| {
        let along = |k: usize| (k as f64 + 0.5) * 2.0 * half / CROP as f64;
        [x - half + along(across), y + half - along(down)]
    };
    let mut is_of = vec![false; grid.rows * grid.columns];
    for (row, column) in &patch.cells {
        is_of[row * grid.columns + column] = true;
    }
    let pixels = || (0..CROP * CROP).map(|k| (k, place(k % CROP, k / CROP)));
    let inside: Vec<bool> = pixels()
        .map(|(_, at)| grid.holds(at) && is_of[grid.index(at)])
        .collect();
    let mut line = inside.clone();
    for _ in 0..LINE {
        let before = line.clone();
        for (k, on) in line.iter_mut().enumerate() {
            let (across, down) = (k % CROP, k / CROP);
            *on |= across > 0 && before[k - 1]
                || across + 1 < CROP && before[k + 1]
                || down > 0 && before[k - CROP]
                || down + 1 < CROP && before[k + CROP];
        }
    }
    let rgb = pixels().flat_map(|(k, at)| {
        if line[k] && !inside[k] {
            RED
        } else {
            colour(at).unwrap_or(WHITE)
        }
    });
    Picture {
        width: CROP,
        height: CROP,
        rgb: rgb.collect(),
    }
}

/// A patch on the survey's heights from above, in the colours of `height_colour` with light from one
/// side; white where the building has none.
pub fn patch_on_survey(scene: &Scene, patch: &Patch) -> Picture {
    let cloud = scene.cloud;
    let grid = &cloud.grid;
    let on = &cloud.mask;
    // of a patch on a neighbour's ground the neighbour's heights are what there is to see
    let theirs = patch.on_neighbours_ground.then_some(&cloud.neighbours);
    let is_shown = |cell: usize| on.cells[cell] || theirs.is_some_and(|on| on.cells[cell]);
    let heights: Vec<f64> = (0..cloud.heights.len())
        .map(|cell| {
            if is_shown(cell) {
                cloud.heights[cell].max(0.0)
            } else {
                0.0
            }
        })
        .collect();
    let of_model = scene
        .shapes
        .last()
        .map(|(_, model)| highest(grid_tops(scene, model)));
    let top = OVER_TOP * cloud.top.max(of_model.unwrap_or(0.0)).max(1.0);
    let slope = |cell: usize, along: usize, count: usize, step: usize| {
        let low = if along > 0 { cell - step } else { cell };
        let high = if along + 1 < count { cell + step } else { cell };
        let cells = ((high - low) / step).max(1) as f64;
        (heights[high] - heights[low]) / (cells * CELL_M)
    };
    cropped(scene, patch, |at| {
        let cell = grid.holds(at).then(|| grid.index(at))?;
        let height = heights[cell];
        if height <= 0.0 {
            return None;
        }
        let (row, column) = (cell / grid.columns, cell % grid.columns);
        let across = slope(cell, column, grid.columns, 1);
        let up = slope(cell, row, grid.rows, grid.columns);
        let normal = 1.0 / (1.0 + across * across + up * up).sqrt();
        let light = ((0.7 * across - 0.5 * up + 0.75) * normal).clamp(0.15, 1.0);
        let bright = 0.35 + 0.75 * light;
        let colour = height_colour(height / top);
        Some(if bright > 1.0 {
            colour.map(|part| (f64::from(part) * bright).min(255.0) as u8)
        } else {
            between(INK, colour, bright)
        })
    })
}

fn grid_tops(scene: &Scene, shape: &[Triangle]) -> Vec<f64> {
    height_map(&scene.cloud.grid, shape)
}

fn highest(tops: Vec<f64>) -> f64 {
    tops.into_iter().fold(0.0, f64::max)
}

/// A patch on an aerial photo, white where it has nothing.
pub fn patch_on_photo(
    scene: &Scene,
    patch: &Patch,
    photo: impl Fn([f64; 2]) -> Option<[u8; 3]>,
) -> Picture {
    cropped(scene, patch, photo)
}
