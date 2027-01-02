//! The pictures of a made box: their size, that they are the same each time, and that what is wrong
//! with a model is seen in them.

mod scenes;

use std::ops::Range;

use scenes::{BOX, ground, points_on, site, surveyed, triangles};
use sfh_measure::{
    BOUNDARY_COLOUR, Cloud, MODEL_COLOUR, MOST_PIXELS, Patch, Picture, REVIEW_LIMITS, Scene,
    SideOffsets, Site, TRY_LIMITS, Triangle, WallsAndRoofs, patch_on_photo, patch_on_survey,
    patches, picture_heights, roof, round_beside, round_the_building, sheet, sides, slices, street,
};

fn cloud(site: &Site) -> Cloud {
    Cloud::of(surveyed(points_on(BOX)), site, &[])
}

fn scene<'a>(site: &'a Site, cloud: &'a Cloud, model: &'a [Triangle]) -> Scene<'a> {
    Scene {
        bid: "made",
        angle_deg: 9.0,
        site,
        cloud,
        shapes: vec![("model", model)],
    }
}

/// How the points stand off the model's walls.
fn offsets(scene: &Scene) -> Option<SideOffsets> {
    let (_, model) = scene.shapes.last()?;
    Some(WallsAndRoofs::of(scene.cloud).side_offsets(model))
}

/// Every picture there is, by its name.
fn all(scene: &Scene) -> Vec<(&'static str, Picture)> {
    let found = match scene.shapes.last() {
        Some((_, model)) => patches(scene.cloud, scene.site, model, TRY_LIMITS),
        None => vec![],
    };
    vec![
        ("slices", slices(scene, &picture_heights(scene.cloud), 1.0)),
        ("sides", sides(scene)),
        ("roof", roof(scene, None)),
        ("roof above 20", roof(scene, Some(20.0))),
        ("round", round_the_building(scene)),
        ("street", street(scene)),
        ("sheet", sheet(scene, &found, offsets(scene).as_ref())),
    ]
}

fn at(picture: &Picture, x: usize, y: usize) -> [u8; 3] {
    let start = 3 * (y * picture.width + x);
    [0, 1, 2].map(|k| picture.rgb[start + k])
}

/// The places of a colour in a part of the picture.
fn places(
    picture: &Picture,
    colour: [u8; 3],
    xs: Range<usize>,
    ys: Range<usize>,
) -> Vec<[usize; 2]> {
    let places = ys.flat_map(|y| xs.clone().map(move |x| [x, y]));
    places
        .filter(|[x, y]| at(picture, *x, *y) == colour)
        .collect()
}

fn count(picture: &Picture, colour: [u8; 3]) -> usize {
    places(picture, colour, 0..picture.width, 0..picture.height).len()
}

#[test]
fn every_picture_is_small_enough_and_the_same_each_time() {
    let site = site(&[[12.0, -10.0, 20.0, 10.0]]);
    let cloud = cloud(&site);
    let model = triangles(BOX);
    let scene = scene(&site, &cloud, &model);
    for ((name, picture), (_, again)) in all(&scene).iter().zip(&all(&scene)) {
        let (width, height) = (picture.width, picture.height);
        assert_eq!(picture.rgb.len(), 3 * width * height, "{name}");
        assert!(
            width.max(height) <= MOST_PIXELS,
            "{name}: {width} by {height}"
        );
        assert!(picture == again, "{name}");
    }
    let sheet = sheet(&scene, &[], None);
    assert_eq!((sheet.width, sheet.height), (1560, 1560));
}

#[test]
fn the_boundary_is_in_every_plan_and_side() {
    let site = site(&[]);
    let cloud = cloud(&site);
    let model = triangles(BOX);
    for (name, picture) in all(&scene(&site, &cloud, &model)) {
        if !["round", "street"].contains(&name) {
            // more than the sample in the legend
            let found = count(&picture, BOUNDARY_COLOUR);
            assert!(found > 400, "{name}: {found}");
        }
    }
}

#[test]
fn a_shape_past_the_picture_is_not_left_out_of_it() {
    let site = site(&[]);
    let cloud = cloud(&site);
    // a wing the survey has nothing of, 12 m past the footprint
    let mut model = triangles(BOX);
    let of_box = slices(&scene(&site, &cloud, &model), &[5.0], 1.0);
    model.extend(triangles([10.0, -4.0, 0.0, 22.0, 4.0, 8.0]));
    let with_wing = slices(&scene(&site, &cloud, &model), &[5.0], 1.0);
    let across = |picture: &Picture| {
        let found = places(
            picture,
            MODEL_COLOUR,
            0..picture.width,
            0..picture.height / 2,
        );
        let xs = found.iter().map(|[x, _]| *x);
        (xs.clone().max().unwrap() - xs.min().unwrap()) as f64
            / found.iter().map(|[_, y]| *y).max().unwrap() as f64
    };
    assert!(across(&with_wing) > 1.2 * across(&of_box));
}

/// The share of a part of a picture that is a full red, as where the survey is far over the model.
fn red(picture: &Picture, xs: Range<usize>, ys: Range<usize>) -> f64 {
    let whole = (xs.len() * ys.len()) as f64;
    let is_red = |[x, y]: [usize; 2]| {
        let [r, g, b] = at(picture, x, y).map(u32::from);
        r > 100 && r > 3 * g && r > 3 * b
    };
    let pixels = ys.flat_map(|y| xs.clone().map(move |x| [x, y]));
    pixels.filter(|at| is_red(*at)).count() as f64 / whole
}

#[test]
fn a_roof_too_low_is_red_on_the_roof_and_the_sheet() {
    let site = site(&[]);
    let cloud = cloud(&site);
    let [x0, y0, z0, x1, y1, z1] = BOX;
    let right = triangles(BOX);
    let low = triangles([x0, y0, z0, x1, y1, z1 - 6.0]);
    // of the two maps beside each other, the middle of the second
    let on_roof = |model: &[Triangle]| {
        let picture = roof(&scene(&site, &cloud, model), None);
        let (w, h) = (picture.width, picture.height);
        assert!(w > h);
        red(&picture, w * 65 / 100..w * 80 / 100, h * 3 / 10..h / 2)
    };
    assert!(on_roof(&low) > 0.95, "{}", on_roof(&low));
    assert_eq!(on_roof(&right), 0.0);
    // and on the sheet, wherever its maps stand
    let on_sheet = |model: &[Triangle]| {
        let picture = sheet(&scene(&site, &cloud, model), &[], None);
        red(&picture, 0..picture.width, 0..picture.height)
    };
    let (low, right) = (on_sheet(&low), on_sheet(&right));
    assert!(low > 0.03 && low > 4.0 * right, "{low}, {right}");
}

/// How many black pixels a picture has: letters, frames and the points a model misses.
fn black(picture: &Picture) -> usize {
    count(picture, [0, 0, 0])
}

#[test]
fn points_outside_the_model_are_black_from_the_side_and_from_around() {
    let site = site(&[]);
    let cloud = cloud(&site);
    let [x0, y0, z0, x1, y1, z1] = BOX;
    let right = triangles(BOX);
    let wrong = [
        ("a third missing", triangles([x0, y0, z0, 3.0, y1, z1])),
        ("6 m too low", triangles([x0, y0, z0, x1, y1, z1 - 6.0])),
        ("2 m along", triangles([x0 + 2.0, y0, z0, x1 + 2.0, y1, z1])),
    ];
    for draw in [sides, round_the_building] {
        let of_right = black(&draw(&scene(&site, &cloud, &right)));
        for (name, model) in &wrong {
            let of_wrong = black(&draw(&scene(&site, &cloud, model)));
            assert!(
                of_wrong > of_right + 1500,
                "{name}: {of_wrong}, not over {of_right}"
            );
        }
    }
}

#[test]
fn ground_with_no_point_is_hatched_and_a_cut_with_none_is_thin() {
    let site = site(&[]);
    let whole = cloud(&site);
    // a hole of 8 by 8 m in the roof, and no point of the walls from 15 to 25 m
    let points = points_on(BOX).into_iter().filter(|[x, y, z]| {
        let in_hole = *z == 50.0 && x.abs() < 4.0 && y.abs() < 4.0;
        !in_hole && !(15.0..25.0).contains(z)
    });
    let sparse = Cloud::of(surveyed(points.collect()), &site, &[]);
    let model = triangles(BOX);
    let hatch = [120, 120, 120];
    let hatched = |cloud: &Cloud| count(&roof(&scene(&site, cloud, &model), None), hatch);
    assert!(hatched(&sparse) > hatched(&whole) + 10_000);
    let cut = |cloud: &Cloud| {
        let picture = slices(&scene(&site, cloud, &model), &[20.0], 1.0);
        count(&picture, MODEL_COLOUR)
    };
    // still there, and much the thinner
    let (thin, thick) = (cut(&sparse), cut(&whole));
    assert!(thin > 1000 && 3 * thin < 2 * thick, "{thin}, {thick}");
}

#[test]
fn nothing_to_draw_is_drawn_without_a_panic() {
    let site = site(&[]);
    let box_cloud = cloud(&site);
    let model = triangles(BOX);
    let without = Scene {
        shapes: vec![],
        ..scene(&site, &box_cloud, &model)
    };
    all(&without);
    all(&scene(&site, &box_cloud, &[]));

    let nowhere = Site {
        footprint: ground([0.0; 4]),
        ..site.clone()
    };
    for points in [vec![], vec![[0.0, 0.0, 5.0]]] {
        for site in [&site, &nowhere] {
            let cloud = Cloud::of(surveyed(points.clone()), site, &[]);
            all(&scene(site, &cloud, &model));
            all(&scene(site, &cloud, &[]));
        }
    }
    slices(&scene(&site, &box_cloud, &model), &[], 1.0);
    slices(
        &scene(&site, &box_cloud, &model),
        &[f64::NAN, -500.0, 1e9],
        1.0,
    );
}

#[test]
fn a_corner_far_off_does_not_push_the_building_out_of_sight() {
    let site = site(&[]);
    let cloud = cloud(&site);
    let mut model = triangles(BOX);
    model.push([[1e6, 1e6, 1e6], [0.0, 0.0, 0.0], [-1e6, 1e6, 0.0]]);
    let picture = slices(&scene(&site, &cloud, &model), &[20.0], 1.0);
    assert!(count(&picture, BOUNDARY_COLOUR) > 400);
    all(&scene(&site, &cloud, &model));
}

#[test]
fn six_heights_from_the_foot_to_the_top() {
    let site = site(&[]);
    assert_eq!(
        picture_heights(&cloud(&site)),
        [3.0, 12.1, 21.2, 30.3, 39.4, 48.5]
    );
}

/// The rows and columns of the pixels in which two pictures of one size differ.
fn differing(a: &Picture, b: &Picture) -> Vec<[usize; 2]> {
    assert_eq!((a.width, a.height), (b.width, b.height));
    let pixels = (0..a.height).flat_map(|y| (0..a.width).map(move |x| [x, y]));
    pixels
        .filter(|[x, y]| at(a, *x, *y) != at(b, *x, *y))
        .collect()
}

#[test]
fn the_street_shows_a_thin_wall() {
    let site = site(&[]);
    let cloud = cloud(&site);
    let right = triangles(BOX);
    let mut with_wall = right.clone();
    with_wall.extend(triangles([10.0, -0.2, 0.0, 14.0, 0.2, 20.0]));
    // as far as the wall goes, so that both pictures have the same scale
    let today = triangles([-10.0, -10.0, 0.0, 14.0, 10.0, 50.0]);
    let drawn = |model: &[Triangle], today: &[Triangle]| {
        street(&Scene {
            shapes: vec![("plain shape", today), ("model", model)],
            ..scene(&site, &cloud, &right)
        })
    };
    let picture = drawn(&right, &today);
    let mut changed = differing(&picture, &drawn(&with_wall, &today));
    // the text under the rows counts the model's triangles
    changed.retain(|[_, y]| *y < picture.height - 120);
    assert!(changed.len() > 200, "{}", changed.len());
    // the second of the three rows: the plain shape is under it, and the points over it
    let mut lower = triangles([-10.0, -10.0, 0.0, 14.0, 10.0, 40.0]);
    lower.extend(triangles([0.0, 0.0, 40.0, 14.0, 10.0, 50.0]));
    let of_today = differing(&picture, &drawn(&right, &lower));
    let rows = |of: &[[usize; 2]]| {
        let ys = of.iter().map(|[_, y]| *y);
        [ys.clone().min().unwrap(), ys.max().unwrap()]
    };
    let ([from, to], [today_from, _]) = (rows(&changed), rows(&of_today));
    assert!(from > picture.height / 4 && to < today_from, "{from} {to}");
    // from -y the wall is at the right end, from +y at the left one
    let quarter = picture.width / 4;
    for column in [0, 2] {
        let within = column * quarter..(column + 1) * quarter;
        let count = changed.iter().filter(|[x, _]| within.contains(x)).count();
        assert!(count > 200, "{column}: {count}");
    }
}

/// A block on the box's roof that the points do not have, and its one patch.
fn blocked(site: &Site, cloud: &Cloud) -> (Vec<Triangle>, Patch) {
    let mut model = triangles(BOX);
    model.extend(triangles([1.0, -7.0, 50.0, 9.0, -1.0, 54.0]));
    let mut found = patches(cloud, site, &model, REVIEW_LIMITS);
    assert_eq!(found.len(), 1);
    (model, found.remove(0))
}

const RED: [u8; 3] = [255, 0, 0];

#[test]
fn a_patch_is_in_the_middle_of_both_its_pictures() {
    let site = site(&[]);
    let cloud = cloud(&site);
    let (model, patch) = blocked(&site, &cloud);
    let scene = scene(&site, &cloud, &model);
    let photo = |_: [f64; 2]| Some([90, 90, 90]);
    for picture in [
        patch_on_survey(&scene, &patch),
        patch_on_photo(&scene, &patch, photo),
    ] {
        assert_eq!((picture.width, picture.height), (640, 640));
        let red = places(&picture, RED, 0..640, 0..640);
        for axis in 0..2 {
            let along = red.iter().map(|at| at[axis] as f64);
            let ends = [
                along.clone().fold(f64::MAX, f64::min),
                along.fold(0.0, f64::max),
            ];
            let middle = (ends[0] + ends[1]) / 2.0;
            assert!((middle - 320.0).abs() <= 5.0, "{axis}: {middle}");
            // 24 m across: the block's 8 and 6 m, and the line outside them
            let long = [8.0, 6.0][axis] * 640.0 / 24.0;
            assert!((ends[1] - ends[0] - long).abs() < 12.0, "{axis}: {ends:?}");
        }
        assert_ne!(at(&picture, 320, 320), RED);
        assert_ne!(at(&picture, 320, 320), [255, 255, 255]);
    }
}

#[test]
fn a_patch_has_white_where_there_is_no_photo() {
    let site = site(&[]);
    let cloud = cloud(&site);
    let (model, patch) = blocked(&site, &cloud);
    let scene = scene(&site, &cloud, &model);
    let half = |[x, _]: [f64; 2]| (x > 5.0).then_some([90, 90, 90]);
    let picture = patch_on_photo(&scene, &patch, half);
    assert_eq!(at(&picture, 20, 20), [255, 255, 255]);
    assert_eq!(at(&picture, 620, 20), [90, 90, 90]);
}

#[test]
fn a_neighbours_shape_is_told_apart_beside_the_model() {
    let site = site(&[[10.0, -10.0, 20.0, 10.0]]);
    let cloud = cloud(&site);
    let model = triangles(BOX);
    let scene = scene(&site, &cloud, &model);
    let beside = triangles([9.0, -10.0, 0.0, 16.0, 10.0, 30.0]);
    let alone = round_beside(&scene, &[]);
    assert!(alone == round_the_building(&scene));
    let both = round_beside(&scene, &[&beside]);
    // purple: more red and blue than green
    let purple = |picture: &Picture| {
        let pixels = picture.rgb.as_chunks::<3>().0;
        let is = |[r, g, b]: &&[u8; 3]| i32::from(*r.min(b)) > i32::from(*g) + 25;
        pixels.iter().filter(is).count()
    };
    assert!(
        purple(&both) > purple(&alone) + 10_000,
        "{} {}",
        purple(&both),
        purple(&alone)
    );
}
