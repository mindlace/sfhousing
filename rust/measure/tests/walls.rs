//! Where a wall stands by its points, on made buildings: a right wall reads right or not at all, and
//! one that is off reads by how much, whatever stands beside it.

mod scenes;

use scenes::{
    Solid, faces_of, points_on, points_on_faces, site, surveyed, triangles, triangles_of, uniform,
};
use sfh_measure::{Cloud, Triangle, try_report};

/// How far off the +x wall of a model is drawn, out over 0.
const DRAWN: [f64; 5] = [-0.7, -0.4, 0.0, 0.4, 0.7];

fn tried(points: Vec<[f64; 3]>, neighbours: &[[f64; 4]], model: &[Triangle]) -> String {
    let site = site(neighbours);
    let plan = sfh_measure::plan_outline(model);
    let cloud = Cloud::of(surveyed(points), &site, &[plan]);
    try_report(&cloud, &site, model, true).text
}

/// What the line of the sides says of one.
fn side<'a>(text: &'a str, side: &str) -> &'a str {
    let line = text.lines().find(|line| line.starts_with("walls by side"));
    let line = line.unwrap_or_else(|| panic!("{text}"));
    let (_, sides) = line.split_once("): ").unwrap();
    let mut sides = sides.split(", ");
    let of = sides.find_map(|of| of.strip_prefix(side)).unwrap();
    of.trim()
}

/// How far off the walls are that are told to be, by their side.
fn walls_off(text: &str) -> Vec<(&str, f64)> {
    let lines = text
        .lines()
        .filter_map(|line| line.strip_prefix("WALL OFF "));
    lines
        .map(|line| {
            let mut words = line.split(' ');
            (
                words.next().unwrap(),
                words.next().unwrap().parse().unwrap(),
            )
        })
        .collect()
}

/// The +x wall is told as it is drawn, `out` metres out, and no other as off.
fn is_told(name: &str, out: f64, text: &str) {
    let off = walls_off(text);
    let number: Option<f64> = side(text, "+x").parse().ok();
    if out == 0.0 {
        assert!(off.is_empty(), "{name}: {text}");
        let is_right = number.is_none_or(|by| by.abs() < 0.05);
        assert!(is_right, "{name}: {text}");
        return;
    }
    let is_near = |by: f64| (by + out).abs() < 0.05;
    assert!(number.is_some_and(is_near), "{name}, {out}: {text}");
    assert_eq!(off.len(), 1, "{name}, {out}: {text}");
    assert!(
        off[0].0 == "+x" && is_near(off[0].1),
        "{name}, {out}: {text}"
    );
}

fn block(east: f64, top: f64) -> Solid {
    [-10.0, -10.0, 0.0, 10.0 + east, 10.0, top]
}

/// Points as if by chance in a box.
fn strewn([x0, y0, z0, x1, y1, z1]: Solid, count: usize) -> Vec<[f64; 3]> {
    let mut chance = uniform();
    let mut within = |low: f64, high: f64| low + (high - low) * chance();
    (0..count)
        .map(|_| [within(x0, x1), within(y0, y1), within(z0, z1)])
        .collect()
}

#[test]
fn a_wall_off_is_told_on_a_low_and_on_a_high_building() {
    for top in [5.0, 9.0, 30.0] {
        for out in DRAWN {
            let text = tried(points_on(block(0.0, top)), &[], &triangles(block(out, top)));
            is_told(&format!("{top} m high"), out, &text);
        }
    }
}

#[test]
fn a_hedge_beside_the_wall_is_no_wall() {
    // as high as the lower third of the wall, from its face to 2 m out
    let hedge = strewn([10.1, -10.0, 0.0, 12.0, 10.0, 3.0], 6000);
    let points = [points_on(block(0.0, 9.0)), hedge].concat();
    for out in DRAWN {
        let text = tried(points.clone(), &[], &triangles(block(out, 9.0)));
        is_told("hedge", out, &text);
    }
}

/// A block with a terrace round it and one on top, each behind a parapet if it has any.
fn terraced(east: f64, parapet: f64) -> Vec<[[f64; 3]; 4]> {
    let plan = |half: f64| [-half, -half, half + east, half];
    let mut plans = Vec::new();
    for (half, from, floor) in [(10.0, 0.0, 6.0), (8.0, 6.0, 14.0)] {
        let top = floor + parapet;
        plans.extend([(plan(half), from), (plan(half), top)]);
        if parapet > 0.0 {
            plans.extend([(plan(half - 0.3), top), (plan(half - 0.3), floor)]);
        }
    }
    plans.push(([0.0; 4], 14.0));
    faces_of(&plans)
}

#[test]
fn a_terrace_or_a_parapet_is_no_wall_out_of_place() {
    for parapet in [0.0, 1.2] {
        let points = points_on_faces(&terraced(0.0, parapet));
        for out in DRAWN {
            let model = triangles_of(&terraced(out, parapet));
            let text = tried(points.clone(), &[], &model);
            let off = walls_off(&text);
            // the lower wall and the upper
            assert_eq!(off.len(), if out == 0.0 { 0 } else { 2 }, "{out}: {text}");
            for (side, by) in off {
                assert!(side == "+x" && (by + out).abs() < 0.05, "{out}: {text}");
            }
            let number: f64 = side(&text, "+x").parse().unwrap();
            assert!((number + out).abs() < 0.05, "{out}: {text}");
        }
    }
}

/// Walls to z 8, and over them a roof whose edge stands 0.4 m past the +x wall.
fn under_an_eave() -> Vec<[f64; 3]> {
    let walls = points_on(block(0.0, 8.0))
        .into_iter()
        .filter(|at| at[2] < 8.0);
    walls
        .chain(points_on([-10.0, -10.0, 7.8, 10.4, 10.0, 8.2]))
        .collect()
}

#[test]
fn a_wall_under_an_eave_is_told_as_that() {
    // the edge is drawn right
    let text = tried(under_an_eave(), &[], &triangles(block(0.4, 8.2)));
    assert_eq!(side(&text, "+x"), "-0.40 under an eave", "{text}");
    assert!(walls_off(&text).is_empty(), "{text}");
    let why = text
        .lines()
        .find(|line| line.starts_with("  under an eave:"));
    assert!(why.unwrap().contains("leave it"), "{text}");
    // it is one wall of two: the other, further back, has none
    let beside = points_on([-10.0, 10.0, 0.0, 4.0, 30.0, 14.0]);
    let points = [under_an_eave(), beside].concat();
    let model = [
        triangles(block(0.4, 8.2)),
        triangles([-10.0, 10.0, 0.0, 4.0, 30.0, 14.0]),
    ]
    .concat();
    let text = tried(points, &[], &model);
    assert_eq!(side(&text, "+x"), "+0.00 and -0.40 under an eave", "{text}");
    assert!(walls_off(&text).is_empty(), "{text}");
    // the wall is
    let text = tried(under_an_eave(), &[], &triangles(block(0.0, 8.2)));
    is_told("eave", 0.0, &text);
    // neither is, out or in
    for out in [0.8, -0.4] {
        let text = tried(under_an_eave(), &[], &triangles(block(out, 8.2)));
        is_told("eave", out, &text);
    }
}

#[test]
fn a_neighbours_wall_is_none_of_this_side() {
    // no point of our own wall there, and all of the neighbour's 0.6 m past the line
    let own = points_on(block(0.0, 9.0))
        .into_iter()
        .filter(|at| at[0] < 9.9);
    let theirs = points_on([10.6, -10.0, 0.0, 20.0, 10.0, 9.0]);
    let points = own.chain(theirs).collect();
    let beside = [10.0, -10.0, 20.0, 10.0];
    let text = tried(points, &[beside], &triangles(block(0.0, 9.0)));
    assert_eq!(side(&text, "+x"), "none", "{text}");
    assert!(walls_off(&text).is_empty(), "{text}");
}

#[test]
fn an_open_roof_under_a_newer_block_is_no_wall() {
    // the survey has a roof at 6 m with rails and plant on it, the model a block to 14 m
    let plant = strewn([-10.0, -10.0, 6.0, 10.0, 10.0, 7.5], 4000);
    let points = [points_on(block(0.0, 6.0)), plant].concat();
    let model = [
        triangles(block(0.0, 6.0)),
        triangles([-8.0, -8.0, 6.0, 8.0, 8.0, 14.0]),
    ]
    .concat();
    let text = tried(points, &[], &model);
    assert!(walls_off(&text).is_empty(), "{text}");
}

#[test]
fn points_that_form_no_line_read_none_and_say_why() {
    // a tree against a wall that no beam met
    let roof = points_on(block(0.0, 9.0))
        .into_iter()
        .filter(|at| at[0] < 9.9);
    let tree = strewn([8.8, -10.0, 0.0, 12.0, 10.0, 9.0], 9000);
    let text = tried(roof.chain(tree).collect(), &[], &triangles(block(0.0, 9.0)));
    assert_eq!(side(&text, "+x"), "none", "{text}");
    assert!(
        text.contains("\n  +x none: the points within 1 m of it form no one line"),
        "{text}"
    );
    assert!(text.contains("none is not right"), "{text}");
    // a wall of 2.5 m
    let low = block(0.0, 2.5);
    let text = tried(points_on(low), &[], &triangles(low));
    assert!(text.contains("none: no wall there is 3 m long"), "{text}");
}

#[test]
fn floors_behind_glass_are_no_wall() {
    // four floors, their edges 0.5 m in from the glass that the beams went through
    let floors = [3.0, 6.0, 9.0].map(|z| {
        let floor = points_on([-9.5, -9.5, z, 9.5, 9.5, z + 0.3]);
        floor
            .into_iter()
            .filter(|at| at[2] < 13.0)
            .collect::<Vec<_>>()
    });
    let roof = points_on([-10.0, -10.0, 11.9, 10.0, 10.0, 12.0]);
    let text = tried(
        [floors.concat(), roof].concat(),
        &[],
        &triangles(block(0.0, 12.0)),
    );
    assert!(walls_off(&text).is_empty(), "{text}");
}

#[test]
fn a_part_of_a_side_that_is_off_is_told_with_its_place() {
    // the south half of the +x wall stands 0.5 m further in than the north half, as the model has not
    let points = [
        points_on([-10.0, 0.0, 0.0, 10.0, 10.0, 12.0]),
        points_on([-10.0, -10.0, 0.0, 9.5, 0.0, 12.0]),
    ]
    .concat();
    let model = [
        triangles([-10.0, 0.0, 0.0, 10.0, 10.0, 12.0]),
        triangles([-10.0, -10.0, 0.0, 10.05, 0.0, 12.0]),
    ]
    .concat();
    let text = tried(points, &[], &model);
    let line = text.lines().find(|line| line.starts_with("WALL OFF"));
    assert_eq!(
        line,
        Some("WALL OFF +x -0.55 m: 10.0 m long, z 0.0 to 12.0; x 10.1 to 10.1, y -10.0 to 0.0"),
        "{text}"
    );
}

#[test]
fn a_wall_is_looked_for_within_a_metre() {
    for (out, told) in [
        (1.0, "-1.00"),
        (1.5, "none"),
        (-1.0, "+1.00"),
        (-1.5, "none"),
    ] {
        let text = tried(points_on(block(0.0, 9.0)), &[], &triangles(block(out, 9.0)));
        assert_eq!(side(&text, "+x"), told, "{out}: {text}");
    }
}
