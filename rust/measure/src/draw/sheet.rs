//! One picture with all an agent has to look at first.

use super::canvas::{Canvas, Rect, wide};
use super::layout::{Part, Placed, Way, arranged, cells};
use super::plan::{Bounds, scale_in};
use super::views::{
    BAR, Foot, Legend, Mark, NORTH_WIDE, Ready, Relief, SIDES, Shown, legend_of_ground,
    legend_of_maps, legend_of_missed, legend_of_model, legend_of_others, legend_of_unsure, number,
};
use super::{FAR_POINTS, POINTS, Picture, Scene};
use crate::report::{walls_notes, walls_told};
use crate::{Patch, SideOffsets};

/// Pixels on each side.
const SIDE: i64 = 1560;
/// The shares of the building's top the slices are at, and the least height of one, m.
const SLICES: [f64; 3] = [0.15, 0.45, 0.8];
const LEAST_SLICE_M: f64 = 1.5;
/// The points a slice shows are this near its height, m.
const HALF_M: f64 = 1.0;
/// The patches that are numbered on the maps and told in the foot.
const MOST_NUMBERED: usize = 9;
const TOLD_A_LINE: usize = 3;

/// The survey's tops and those less the model's, three slices, the two sides and the points on the
/// model, arranged so that the plans are as large as the building's shape lets them be.
/// `patches` are numbered from 1 on both maps and told in the foot, the first nine of them, after
/// the `offsets` of the model's walls. `try_report` gives both.
pub fn sheet(scene: &Scene, patches: &[Patch], offsets: Option<&SideOffsets>) -> Picture {
    drawn(scene, patches, offsets, For::Maker)
}

/// The same sheet for who judges the model, and has a text beside it in place of the command.
pub fn sheet_to_review(scene: &Scene, patches: &[Patch], offsets: &SideOffsets) -> Picture {
    drawn(scene, patches, Some(offsets), For::Reviewer)
}

/// Whom the foot tells where to read more.
#[derive(Clone, Copy, PartialEq)]
enum For {
    Maker,
    Reviewer,
}

fn drawn(scene: &Scene, patches: &[Patch], offsets: Option<&SideOffsets>, reader: For) -> Picture {
    let ready = Ready::new(scene);
    let relief = ready.relief();
    let numbered = &patches[..patches.len().min(MOST_NUMBERED)];
    let foot = foot_of(&ready, &relief, patches, offsets, reader);
    let room = SIDE - foot.height(SIDE);
    let [maps, slices, sides, solid] = placed(&ready, room);

    let mut canvas = Canvas::new(SIDE, SIDE);
    let plan = ready.heights(&mut canvas, maps.cells[0], maps.scale, &relief, None);
    number(&mut canvas, &plan, &ready, numbered);
    if let Some(cell) = maps.cells.get(1)
        && let Some(plan) = ready.apart(&mut canvas, *cell, maps.scale, &relief)
    {
        number(&mut canvas, &plan, &ready, numbered);
    }
    for (side, cell) in SIDES.into_iter().zip(sides.cells) {
        ready.side(&mut canvas, cell, sides.scale, side);
    }
    let top = scene.cloud.top;
    for (share, cell) in SLICES.into_iter().zip(slices.cells) {
        let z = (top * share).max(LEAST_SLICE_M);
        ready.slice(&mut canvas, cell, slices.scale, z, HALF_M);
    }
    let cell = solid.cells[0];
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

/// In place of `walls_notes`, which would take the plans' room.
const NOTES: &str =
    "what to do about them, and why none is not right, nor wrong: read what try says";

const NOTES_TO_REVIEW: &str = "none is not right, nor wrong: review.txt says what these lines mean";

/// A wall that stands a little off changes a strip along it that is told as no place.
const BANDS: &str = "a band along a wall under about 2 m wide gets no number: look along the walls \
                     for a long red or blue band on the right map (survey less model)";

/// The lines and the legend under the parts.
fn foot_of(
    ready: &Ready,
    relief: &Relief,
    patches: &[Patch],
    offsets: Option<&SideOffsets>,
    reader: For,
) -> Foot {
    let numbered = &patches[..patches.len().min(MOST_NUMBERED)];
    let mut lines = ready.told();
    if let Some(of_model) = lines.get_mut(1).filter(|_| !ready.scene.shapes.is_empty()) {
        let count = match (numbered.len(), patches.len()) {
            // who judges would take the other for a word on the whole model
            (0, _) if reader == For::Reviewer => "none numbered".to_owned(),
            (0, _) => "no patch large enough to number".to_owned(),
            (few, all) if few < all => format!("{few} of {all} numbered"),
            (few, _) => format!("{few} numbered"),
        };
        of_model.push_str(&format!("; patches on the maps: {count}"));
        if reader == For::Reviewer {
            lines.extend(folded(BANDS));
        }
    }
    if let Some(offsets) = offsets {
        let mut told = walls_told(offsets, ready.scene.bid, false);
        let mut notes = NOTES;
        if reader == For::Reviewer {
            notes = NOTES_TO_REVIEW;
            for line in &mut told {
                if let Some((more, _)) = line.split_once(": scripts/assay") {
                    *line = format!("{more}: review.txt names them");
                }
            }
        }
        lines.extend(told.iter().flat_map(|line| folded(line)));
        if !walls_notes(offsets).is_empty() {
            lines.push(notes.to_owned());
        }
    }
    lines.extend(told(numbered));
    let mut legend: Legend = vec![
        (Mark::Dots(POINTS), "blue dots: lidar points".to_owned()),
        (
            Mark::Dots(FAR_POINTS),
            "orange dots: far half, in the sides".to_owned(),
        ),
    ];
    legend.extend(legend_of_others());
    if let Some((_, model)) = ready.scene.shapes.last()
        && !model.is_empty()
    {
        let (mark, text) = legend_of_model();
        legend.push((mark, format!("{text}, pink inside it")));
        legend.push(legend_of_unsure());
        legend.push(legend_of_missed());
    }
    legend.extend(legend_of_maps(ready, relief));
    legend.extend(legend_of_ground(ready));
    Foot {
        lines,
        legend,
        north: Some(ready.scene.angle_deg),
    }
}

/// The least width of a cell, for its title, and the least height.
const LEAST_MAP: i64 = 336;
const LEAST_SLICE: i64 = 240;
const LEAST_SOLID: i64 = 260;
const LEAST_HIGH: i64 = 120;

/// Where the maps, the slices, the sides and the view from a corner stand over the foot. The maps
/// count the most, then the slices: a shape is judged by its plans first.
fn placed(ready: &Ready, room: i64) -> [Placed; 4] {
    let plans = |count: usize, columns: usize, beside: i64, least: i64| {
        move |size: [i64; 2]| {
            let cells = cells(count, columns, size);
            let [width, height] = [cells[0].width(), cells[0].height()];
            let has_room = width >= least && height >= LEAST_HIGH;
            Way {
                cells,
                scale: has_room.then(|| scale_in(width - beside, height, ready.plan)),
            }
        }
    };
    let maps = if ready.model.is_some() { 2 } else { 1 };
    let bounds = SIDES.map(|side| ready.side_bounds(side));
    let of_sides = move |cells: Vec<Rect>| {
        let scale_of = |k: usize| scale_in(cells[k].width(), cells[k].height(), bounds[k]);
        let has_room = |cell: &Rect| cell.width() >= LEAST_SLICE && cell.height() >= LEAST_HIGH;
        let scale = cells
            .iter()
            .all(has_room)
            .then(|| scale_of(0).min(scale_of(1)));
        Way { cells, scale }
    };
    let solid = move |[width, height]: [i64; 2]| {
        let has_room = width >= LEAST_SOLID && height >= LEAST_HIGH;
        Way {
            // a little apart from what is beside and under it
            cells: vec![Rect::sized(4, 0, width - 8, height - 4)],
            scale: has_room.then(|| ready.scale_of_solid(width - 8, height - 4)),
        }
    };
    let parts = [
        Part {
            weight: 4.0,
            ways: (1..=maps)
                .rev()
                .map(|columns| Box::new(plans(maps, columns, BAR, LEAST_MAP)) as _)
                .collect(),
        },
        Part {
            weight: 2.0,
            ways: (1..=SLICES.len())
                .rev()
                .map(|columns| Box::new(plans(SLICES.len(), columns, 0, LEAST_SLICE)) as _)
                .collect(),
        },
        Part {
            weight: 1.0,
            ways: vec![
                Box::new(move |size| of_sides(by_metres(bounds, size))),
                Box::new(move |size| of_sides(cells(2, 1, size))),
            ],
        },
        Part {
            weight: 0.5,
            ways: vec![Box::new(solid)],
        },
    ];
    let placed = arranged(&parts, [SIDE, room]);
    placed.try_into().ok().expect("as many as the parts")
}

/// The sides beside each other, each as wide as its metres.
fn by_metres(bounds: [Bounds; 2], [width, height]: [i64; 2]) -> Vec<Rect> {
    let wide = bounds.map(|bounds| bounds[2] - bounds[0] + 6.0);
    let split = (width as f64 * wide[0] / (wide[0] + wide[1])) as i64;
    vec![
        Rect::sized(0, 0, split, height),
        Rect::sized(split, 0, width - split, height),
    ]
}

/// The text in lines that the sheet has room for beside the arrow, parted between words.
fn folded(text: &str) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for word in text.split(' ') {
        match lines.last_mut() {
            Some(line) if wide(line) + wide(" ") + wide(word) < SIDE - 8 - NORTH_WIDE => {
                line.push(' ');
                line.push_str(word);
            }
            _ => lines.push(word.to_owned()),
        }
    }
    lines
}

/// What the numbered patches are, a few words each.
fn told(numbered: &[Patch]) -> Vec<String> {
    let few_words = |(k, patch): (usize, &Patch)| {
        let by = match patch.survey_top {
            Some(top) => format!("by {:.1} m", (top - patch.model_top).abs()),
            None => format!("model top {:.1}", patch.model_top),
        };
        let narrow = if patch.narrow { " narrow" } else { "" };
        let kind = patch.kind.name();
        format!("{} {kind}{narrow} {:.0} m2 {by}", k + 1, patch.area_m2)
    };
    let told: Vec<String> = numbered.iter().enumerate().map(few_words).collect();
    told.chunks(TOLD_A_LINE).map(|few| few.join("; ")).collect()
}

/// The cells of the two maps of a sheet.
#[cfg(test)]
pub(super) fn maps_of_sheet(scene: &Scene, patches: &[Patch]) -> Vec<Rect> {
    let ready = Ready::new(scene);
    let room = SIDE - foot_of(&ready, &ready.relief(), patches, None, For::Maker).height(SIDE);
    let [maps, ..] = placed(&ready, room);
    maps.cells
}

#[cfg(test)]
mod tests {
    use super::super::plan::Plan;
    use super::super::scenes::{BOX, ground, points_on, site, surveyed, triangles};
    use super::super::views::{APART, title_of_slice};
    use super::*;
    use crate::{Cloud, Reading, Site, Unseen, Wall, WallsAndRoofs};

    /// The lines of the foot, with the offsets of the model's walls and no difference.
    fn foot_lines(ready: &Ready) -> Vec<String> {
        let model = ready.model.unwrap();
        let offsets = WallsAndRoofs::of(ready.scene.cloud).side_offsets(model);
        foot_of(ready, &ready.relief(), &[], Some(&offsets), For::Maker).lines
    }

    #[test]
    fn what_the_foot_says_of_the_sides_fits_its_width() {
        // as much as can be said at once: every side by a neighbour, and more walls off than are named
        let wall = |side: usize, reading: Reading| Wall {
            side,
            ends: [[-110.5, -110.5], [110.5, -110.5]],
            from_z: 100.0,
            to_z: 200.0,
            area_m2: 100.0,
            by_neighbour: true,
            reading,
        };
        let walls = |k: usize| match k {
            0 => wall(0, Reading::UnderEave(-0.8)),
            1..=6 => wall(1, Reading::At(0.8)),
            7 => wall(2, Reading::Unseen(Unseen::NoLine)),
            _ => wall(3, Reading::Unseen(Unseen::NoWall)),
        };
        let offsets = SideOffsets {
            walls: (0..9).map(walls).collect(),
            over_line: [false; 4],
        };
        with_box(BOX, |ready| {
            let foot = foot_of(ready, &ready.relief(), &[], Some(&offsets), For::Maker);
            // the plans keep most of the sheet
            assert!(foot.height(SIDE) <= SIDE / 3, "{}", foot.height(SIDE));
            let lines = foot.lines;
            for line in &lines {
                assert!(8 + wide(line) <= SIDE, "{line}");
            }
            assert_eq!(lines.last().unwrap(), NOTES, "{lines:?}");
        });
    }

    /// Where the parts of a box's sheet stand.
    fn of_box(solid: [f64; 6]) -> [Placed; 4] {
        with_box(solid, |ready| placed(ready, 1300))
    }

    fn with_box<T>(solid: [f64; 6], ask: impl FnOnce(&Ready) -> T) -> T {
        let site = Site {
            footprint: ground([solid[0], solid[1], solid[3], solid[4]]),
            ..site(&[])
        };
        let cloud = Cloud::of(surveyed(points_on(solid)), &site, &[]);
        let model = triangles(solid);
        let scene = Scene {
            bid: "made",
            angle_deg: 0.0,
            site: &site,
            cloud: &cloud,
            shapes: vec![("model", &model)],
        };
        ask(&Ready::new(&scene))
    }

    #[test]
    fn the_plans_are_large_whatever_the_shape() {
        // the least pixels a metre of the maps; one arrangement for all gave the first two 15.0 and 1.2
        for (name, solid, least) in [
            ("square", BOX, 15.0),
            ("500 m wide", [-250.0, -20.0, 0.0, 250.0, 20.0, 30.0], 2.4),
            ("150 m tall", [-10.0, -75.0, 0.0, 10.0, 75.0, 30.0], 7.0),
        ] {
            let maps = &of_box(solid)[0];
            assert!(maps.scale >= least, "{name}: {:.2}", maps.scale);
        }
    }

    #[test]
    fn a_foot_with_no_number_is_no_pass() {
        let site = site(&[]);
        let cloud = Cloud::of(surveyed(points_on(BOX)), &site, &[]);
        // 1 m along x: no patch is large enough, and two walls are off
        let model = triangles([-9.0, -10.0, 0.0, 11.0, 10.0, 50.0]);
        let scene = Scene {
            bid: "made",
            angle_deg: 0.0,
            site: &site,
            cloud: &cloud,
            shapes: vec![("model", &model)],
        };
        let ready = Ready::new(&scene);
        let lines = foot_lines(&ready);
        assert!(
            lines[1].ends_with("no patch large enough to number"),
            "{lines:?}"
        );
        assert_eq!(
            lines[2],
            "walls by side, m (+ the points stand outside): +x -1.00, -x +1.00, +y +0.00, -y +0.00"
        );
        assert!(
            lines[3].starts_with("WALL OFF +x -1.00 m: 20.0 m long"),
            "{lines:?}"
        );
        assert!(lines[4].starts_with("WALL OFF -x +1.00 m"), "{lines:?}");
        // walls with no point near them are told apart from right ones
        let bare = Cloud::of(surveyed(vec![[0.0, 0.0, 5.0]]), &site, &[]);
        let scene = Scene {
            cloud: &bare,
            ..scene
        };
        let ready = Ready::new(&scene);
        let lines = foot_lines(&ready);
        // the model is past the picture too: 50 m over a survey of 5 m
        assert!(
            lines[1].ends_with("no patch large enough to number"),
            "{lines:?}"
        );
        assert!(lines[2].starts_with("MODEL GOES ON"), "{lines:?}");
        assert!(lines[3].contains("+x none"), "{lines:?}");
        assert_eq!(lines[4], NOTES, "{lines:?}");
    }

    #[test]
    fn a_wall_far_off_is_not_said_to_have_too_few_points() {
        let site = site(&[]);
        let cloud = Cloud::of(surveyed(points_on(BOX)), &site, &[]);
        // the +x wall has thousands of points, 5 m from the model's
        let model = triangles([-5.0, -10.0, 0.0, 15.0, 10.0, 50.0]);
        let scene = Scene {
            bid: "made",
            angle_deg: 0.0,
            site: &site,
            cloud: &cloud,
            shapes: vec![("model", &model)],
        };
        let ready = Ready::new(&scene);
        let lines = foot_lines(&ready);
        assert!(lines[2].contains("+x none"), "{lines:?}");
        assert_eq!(lines[3], NOTES, "{lines:?}");
        assert!(lines.iter().all(|line| wide(line) < SIDE - 80), "{lines:?}");
    }

    #[test]
    fn who_judges_is_told_of_the_bands_without_a_number_and_who_makes_is_not() {
        let patch = Patch {
            kind: crate::PatchKind::Missing,
            narrow: false,
            area_m2: 30.0,
            volume_m3: 90.0,
            survey_top: Some(12.0),
            model_top: 0.0,
            on_neighbours_ground: false,
            neighbour: None,
            bounds: [0.0, 0.0, 5.0, 6.0],
            cells: vec![],
        };
        with_box(BOX, |ready| {
            let offsets = WallsAndRoofs::of(ready.scene.cloud).side_offsets(ready.model.unwrap());
            for (patches, of_maker, of_reviewer) in [
                (
                    vec![],
                    "patches on the maps: no patch large enough to number",
                    "patches on the maps: none numbered",
                ),
                (
                    vec![patch.clone()],
                    "patches on the maps: 1 numbered",
                    "patches on the maps: 1 numbered",
                ),
            ] {
                let [maker, reviewer] = [For::Maker, For::Reviewer].map(|reader| {
                    foot_of(ready, &ready.relief(), &patches, Some(&offsets), reader).lines
                });
                assert!(maker[1].ends_with(of_maker), "{maker:?}");
                assert!(reviewer[1].ends_with(of_reviewer), "{reviewer:?}");
                let told = reviewer.join(" ");
                assert!(
                    told.contains("under about 2 m wide gets no number"),
                    "{told}"
                );
                assert!(
                    told.contains("long red or blue band on the right map"),
                    "{told}"
                );
                assert!(!maker.join(" ").contains("band"), "{maker:?}");
                assert!(
                    reviewer.iter().all(|line| wide(line) < SIDE - 80),
                    "{reviewer:?}"
                );
            }
        });
    }

    #[test]
    fn a_title_stays_in_its_cell() {
        // panels much narrower than their cells, and one that is not
        for solid in [
            [-4.0, -4.0, 0.0, 4.0, 4.0, 400.0],
            [-1.0, -20.0, 0.0, 1.0, 20.0, 300.0],
            BOX,
        ] {
            with_box(solid, |ready| {
                let [maps, slices, sides, _] = placed(ready, 1300);
                let mut titles = vec![
                    (ready.map_in(maps.cells[1], maps.scale), APART.to_owned()),
                    (
                        Plan::new(slices.cells[0], slices.scale, ready.plan),
                        title_of_slice(99.9, true),
                    ),
                ];
                for (side, cell) in SIDES.into_iter().zip(sides.cells) {
                    let plan = Plan::new(cell, sides.scale, ready.side_bounds(side));
                    titles.push((plan, side.title.to_owned()));
                }
                for (plan, title) in titles {
                    let (from, cell) = (plan.title_from(&title), plan.cell);
                    let to = from + wide(&title);
                    let is_in = from >= cell.x0 && to <= cell.x1;
                    assert!(is_in, "{solid:?} {title}: {from} to {to} in {cell:?}");
                }
            });
        }
    }

    #[test]
    fn a_slices_title_has_room_in_its_cell() {
        for z in [1.5, 7.8, 99.94, 99.96, 250.0] {
            for is_without_model in [false, true] {
                let title = title_of_slice(z, is_without_model);
                assert!(wide(&title) <= LEAST_SLICE, "{title}");
            }
        }
    }

    #[test]
    fn no_part_stands_on_another() {
        for solid in [
            BOX,
            [-250.0, -20.0, 0.0, 250.0, 20.0, 30.0],
            [-10.0, -75.0, 0.0, 10.0, 75.0, 30.0],
            [-1.0, -1.0, 0.0, 1.0, 1.0, 300.0],
        ] {
            let parts = of_box(solid);
            assert_eq!(parts.each_ref().map(|part| part.cells.len()), [2, 3, 2, 1]);
            let all: Vec<&Rect> = parts.iter().flat_map(|part| &part.cells).collect();
            for (k, a) in all.iter().enumerate() {
                assert!(a.x0 >= 0 && a.y0 >= 0 && a.x1 <= SIDE && a.y1 <= 1300);
                let is_apart =
                    |b: &&Rect| a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0;
                assert!(all[k + 1..].iter().all(is_apart));
            }
        }
    }
}
