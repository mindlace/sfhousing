//! Tests of what is drawn where, on scenes that are not the same turned round or mirrored.

use super::canvas::{Canvas, Colour, Rect};
use super::plan::{Bounds, Plan, scale_in};
use super::scenes::{BOX, ground, points_on, site, surveyed, triangles};
use super::sheet::{maps_of_sheet, sheet};
use super::views::{Legend, Ready, SIDES, legend_of_sides};
use super::{FAR_POINTS, INK, MODEL_TINT, POINTS, Picture, Scene, WHITE};
use crate::{Cloud, Difference, Site, Triangle, differences, plan_outline};

/// Low, and past the box at +x and at +y.
const WING: [f64; 6] = [6.0, 6.0, 0.0, 18.0, 16.0, 12.0];
const SIZE: i64 = 900;
const OFF_GROUND: [Colour; 2] = [[90, 40, 120], [225, 205, 235]];

fn with_wing() -> Vec<Triangle> {
    [triangles(BOX), triangles(WING)].concat()
}

fn scene<'a>(site: &'a Site, cloud: &'a Cloud, model: &'a [Triangle]) -> Scene<'a> {
    Scene {
        bid: "made",
        angle_deg: 0.0,
        site,
        cloud,
        shapes: vec![("model", model)],
    }
}

/// A panel on a picture of its own, and where its places are.
struct Panel {
    picture: Picture,
    plan: Plan,
}

impl Panel {
    fn of(bounds: Bounds, draw: impl FnOnce(&mut Canvas, Rect, f64)) -> Panel {
        let cell = Rect::sized(0, 0, SIZE, SIZE);
        let scale = scale_in(SIZE - super::views::BAR, SIZE, bounds);
        let mut canvas = Canvas::new(SIZE, SIZE);
        draw(&mut canvas, cell, scale);
        let picture = canvas.picture();
        let plan = Plan::new(cell, scale, bounds);
        Panel { picture, plan }
    }

    /// How many pixels within 1 m of a place have one of the colours.
    fn count(&self, at: [f64; 2], colours: &[Colour]) -> usize {
        self.count_by(at, |pixel| colours.contains(&pixel))
    }

    fn count_by(&self, at: [f64; 2], is: impl Fn(Colour) -> bool) -> usize {
        let [x, y] = self.plan.spot(at).map(|along| along as i64);
        let reach = self.plan.scale as i64;
        let about = Rect::sized(x - reach, y - reach, 2 * reach, 2 * reach).pixels();
        about
            .filter(|[x, y]| {
                let start = 3 * (y * SIZE + x) as usize;
                is([0, 1, 2].map(|k| self.picture.rgb[start + k]))
            })
            .count()
    }
}

fn side(scene: &Scene, k: usize) -> Panel {
    let ready = Ready::new(scene);
    Panel::of(ready.side_bounds(SIDES[k]), |canvas, cell, scale| {
        ready.side(canvas, cell, scale, SIDES[k]);
    })
}

/// The map of the differences, its places as if it had no colour bar.
fn apart(scene: &Scene) -> Panel {
    let ready = Ready::new(scene);
    let mut plan = None;
    let mut panel = Panel::of(ready.plan, |canvas, cell, scale| {
        plan = ready.apart(canvas, cell, scale, &ready.relief());
    });
    panel.plan = plan.unwrap();
    panel
}

fn slice(scene: &Scene, z: f64) -> Panel {
    let ready = Ready::new(scene);
    Panel::of(ready.plan, |canvas, cell, scale| {
        ready.slice(canvas, cell, scale, z, 1.0);
    })
}

#[test]
fn a_wing_is_on_its_own_side_of_each_side() {
    let site = site(&[]);
    let of_box = Cloud::of(surveyed(points_on(BOX)), &site, &[]);
    let model = with_wing();
    // the wing past the box: from -y at x 10 to 18, from +x at y 10 to 16
    for (k, along) in [(0, 14.0), (1, 13.5)] {
        let panel = side(&scene(&site, &of_box, &model), k);
        assert!(panel.count([along, 6.0], &[MODEL_TINT]) > 100, "side {k}");
        assert_eq!(panel.count([-12.5, 6.0], &[MODEL_TINT]), 0, "side {k}");
    }
    // and the points of one that the model lacks
    let whole = Site {
        footprint: site.footprint.union(&ground([6.0, 6.0, 18.0, 16.0])),
        ..site.clone()
    };
    let points = [points_on(BOX), points_on(WING)].concat();
    let cloud = Cloud::of(surveyed(points), &whole, &[]);
    let without = triangles(BOX);
    for (k, along) in [(0, 14.0), (1, 13.5)] {
        let panel = side(&scene(&whole, &cloud, &without), k);
        assert!(panel.count([along, 6.0], &[INK]) > 100, "side {k}");
        assert_eq!(panel.count([-12.5, 6.0], &[INK]), 0, "side {k}");
    }
    // a model with all the points has none of them black
    for k in [0, 1] {
        let panel = side(&scene(&whole, &cloud, &model), k);
        let along = [14.0, 13.5][k];
        assert_eq!(panel.count([along, 6.0], &[INK]), 0, "side {k}");
    }
}

#[test]
fn the_nearer_half_of_the_points_is_blue() {
    let site = site(&[]);
    // near the eye low, far from it high: from -y the lower y is near, from +x the higher x
    for (k, near, far) in [
        (0, [-9.0, -9.0, 9.0, -3.0], [-9.0, 3.0, 9.0, 9.0]),
        (1, [3.0, -9.0, 9.0, 9.0], [-9.0, -9.0, -3.0, 9.0]),
    ] {
        let part = |[x0, y0, x1, y1]: [f64; 4], z: f64| points_on([x0, y0, z, x1, y1, z + 15.0]);
        let points = [part(near, 1.0), part(far, 25.0)].concat();
        let cloud = Cloud::of(surveyed(points), &site, &[]);
        let without = Scene {
            shapes: vec![],
            ..scene(&site, &cloud, &[])
        };
        let panel = side(&without, k);
        for (z, most, least) in [(8.0, POINTS, FAR_POINTS), (32.0, FAR_POINTS, POINTS)] {
            let count = |colour| panel.count([0.0, z], &[colour]);
            // a row at the middle may fall to the other half
            assert!(
                count(most) > 20 && count(most) > 3 * count(least),
                "side {k} at {z}: {} {}",
                count(most),
                count(least)
            );
        }
    }
}

#[test]
fn a_model_off_its_ground_is_purple() {
    let site = site(&[[10.0, -10.0, 20.0, 10.0]]);
    let model = triangles([-10.0, -10.0, 0.0, 14.0, 10.0, 50.0]);
    let cloud = Cloud::of(surveyed(points_on(BOX)), &site, &[plan_outline(&model)]);
    let panel = apart(&scene(&site, &cloud, &model));
    assert!(panel.count([12.5, 4.0], &OFF_GROUND) > 100);
    assert_eq!(panel.count([5.0, 4.0], &OFF_GROUND), 0);
}

#[test]
fn a_part_past_the_clouds_grid_is_seen_and_one_past_the_picture_told() {
    let site = site(&[]);
    // made without the model's outline
    let cloud = Cloud::of(surveyed(points_on(BOX)), &site, &[]);
    let near = [
        triangles(BOX),
        triangles([18.0, -4.0, 0.0, 26.0, 4.0, 20.0]),
    ]
    .concat();
    let scene_of = |model| scene(&site, &cloud, model);
    assert!(apart(&scene_of(&near)).count([24.0, 0.0], &OFF_GROUND) > 100);
    assert!(slice(&scene_of(&near), 10.0).count([24.0, 0.0], &[MODEL_TINT]) > 100);
    let told = |model| Ready::new(&scene_of(model)).told().join("\n");
    assert!(!told(&near).contains("PAST THE PICTURE"), "{}", told(&near));
    let far = [
        triangles(BOX),
        triangles([70.0, -4.0, 0.0, 78.0, 4.0, 20.0]),
    ]
    .concat();
    let line = "MODEL GOES ON PAST THE PICTURE: x -10 to 78, y -10 to 10, z 0 to 50";
    assert!(told(&far).contains(line), "{}", told(&far));
}

#[test]
fn a_neighbours_points_support_no_cut() {
    // 10 m high, its neighbour 40 m, and the model 30 m
    let low = [-10.0, -10.0, 0.0, 9.9, 10.0, 10.0];
    let points = [
        points_on(low),
        points_on([10.2, -10.0, 0.0, 20.0, 10.0, 40.0]),
    ]
    .concat();
    let site = site(&[[10.0, -10.0, 20.0, 10.0]]);
    let cloud = Cloud::of(surveyed(points), &site, &[]);
    let model = triangles([-10.0, -10.0, 0.0, 10.0, 10.0, 30.0]);
    let count = |z: f64| {
        let panel = slice(&scene(&site, &cloud, &model), z);
        let wide = 2 * panel.plan.scale as usize;
        // the cut's red, and where its edge is blended
        let red = panel.count_by([10.0, 0.0], |[r, g, b]| r > 150 && g < 110 && b < 110);
        red as f64 / wide as f64
    };
    assert!(count(18.0) <= 1.0, "{}", count(18.0));
    assert!(count(5.0) > 1.5 * count(18.0), "{}", count(5.0));
}

#[test]
fn a_neighbours_points_are_not_drawn_as_those_on_nobodys_ground() {
    let site = site(&[[12.2, -10.0, 24.0, 10.0]]);
    let points = [
        points_on(BOX),
        points_on([13.0, -4.0, 0.0, 20.0, 4.0, 12.0]),
        points_on([-15.0, -4.0, 0.0, -13.0, 4.0, 12.0]),
    ];
    let cloud = Cloud::of(surveyed(points.concat()), &site, &[]);
    let model = triangles(BOX);
    let panel = slice(&scene(&site, &cloud, &model), 6.0);
    let (light, dark) = ([185; 3], [110; 3]);
    assert!(panel.count([13.0, 0.0], &[light]) > 10 && panel.count([13.0, 0.0], &[dark]) == 0);
    assert!(panel.count([-13.0, 0.0], &[dark]) > 10 && panel.count([-13.0, 0.0], &[light]) == 0);
}

#[test]
fn ground_not_looked_at_is_not_the_white_of_agreement() {
    let site = site(&[]);
    let cloud = Cloud::of(surveyed(points_on(BOX)), &site, &[]);
    let model = triangles(BOX);
    let panel = apart(&scene(&site, &cloud, &model));
    assert!(panel.count([5.0, 5.0], &[WHITE]) > 100);
    assert_eq!(panel.count([12.4, 5.0], &[WHITE]), 0);
}

#[test]
fn the_legend_of_the_sides_says_that_the_boundary_is_its_outermost() {
    let site = site(&[]);
    let cloud = Cloud::of(surveyed(points_on(BOX)), &site, &[]);
    let model = triangles(BOX);
    let legend: Legend = legend_of_sides(&Ready::new(&scene(&site, &cloud, &model)));
    assert!(
        legend
            .iter()
            .any(|(_, text)| text.contains("boundary") && text.contains("outermost"))
    );
}

#[test]
fn a_difference_has_its_number_on_both_maps() {
    let site = site(&[]);
    let cloud = Cloud::of(surveyed(points_on(BOX)), &site, &[]);
    let [x0, y0, z0, x1, y1, z1] = BOX;
    let low = triangles([x0, y0, z0, x1, y1, z1 - 6.0]);
    let scene = scene(&site, &cloud, &low);
    let found = differences(&cloud, &low, 1.0, 4.0);
    assert_eq!(found.len(), 1);
    // told in the foot alike, and with no cell to have its number in
    let nowhere = Difference {
        cells: vec![],
        ..found[0].clone()
    };
    let (with, without) = (sheet(&scene, &found, None), sheet(&scene, &[nowhere], None));
    let differ = |[x, y]: [i64; 2]| {
        let start = 3 * (y * with.width as i64 + x) as usize;
        with.rgb[start..start + 3] != without.rgb[start..start + 3]
    };
    let maps = maps_of_sheet(&scene, &found);
    for map in maps {
        let count = map.pixels().filter(|at| differ(*at)).count();
        assert!((400..1500).contains(&count), "{count}");
    }
}
