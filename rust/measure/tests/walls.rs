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

/// The one line that tells of the walls without a line.
fn no_line(text: &str) -> Option<&str> {
    let mut found = text.lines().filter(|line| line.starts_with("  no line: "));
    let first = found.next();
    assert_eq!(found.next(), None, "{text}");
    first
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
    under_a_roof(0.4)
}

/// The same with a roof whose edge stands so far past the wall.
fn under_a_roof(out: f64) -> Vec<[f64; 3]> {
    let walls = points_on(block(0.0, 8.0))
        .into_iter()
        .filter(|at| at[2] < 8.0);
    walls
        .chain(points_on([-10.0, -10.0, 7.8, 10.0 + out, 10.0, 8.2]))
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

/// An agent draws wall and roof as one outline: told to move the wall alone, it would pull in an edge
/// that is too far in already.
#[test]
fn a_wall_off_under_a_roof_that_reaches_further_leaves_the_roofs_edge() {
    // the wall is drawn 0.4 m too far out, and the roof goes on past it
    for past in [0.25, 0.5, 0.8] {
        let text = tried(under_a_roof(0.4 + past), &[], &triangles(block(0.4, 8.2)));
        is_told("roof", 0.4, &text);
        let notes: Vec<&str> = text
            .lines()
            .filter(|line| line.starts_with("  WALL OFF: "))
            .collect();
        assert_eq!(notes.len(), 1, "{past}: {text}");
        assert!(
            notes[0].contains(
                "move only the wall: the roof's edge stays where the points show it, further out too"
            ),
            "{past}: {text}"
        );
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
    assert_eq!(
        no_line(&text),
        Some("  no line: +x 1 of 1 walls (20 m); nothing tells of these: slices, ask near"),
        "{text}"
    );
    // a wall of 2.5 m
    let low = block(0.0, 2.5);
    let text = tried(points_on(low), &[], &triangles(low));
    assert_eq!(
        no_line(&text),
        Some(
            "  no line: +x, -x, +y, -y no wall to look for; nothing tells of these: slices, ask near"
        ),
        "{text}"
    );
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
        // past it no line tells the wall
        assert_eq!(no_line(&text).is_some(), told == "none", "{out}: {text}");
        assert_eq!(walls_off(&text).is_empty(), told == "none", "{text}");
    }
}

#[test]
fn a_tree_by_the_top_of_a_wall_is_no_eave() {
    // the wall is drawn too far out, and a tree's crown stands beside its top metre
    let crown = strewn([10.0, -10.0, 7.8, 13.0, 10.0, 9.4], 9000);
    let points = [points_on(block(0.0, 9.0)), crown].concat();
    for out in [0.4, 0.6, 0.8] {
        let text = tried(points.clone(), &[], &triangles(block(out, 9.0)));
        is_told("tree", out, &text);
    }
}

#[test]
fn a_side_tells_its_walls_without_a_line() {
    // a right wall of 8 m beside one of 12 m that no beam met
    let points: Vec<_> = points_on(block(0.0, 9.0))
        .into_iter()
        .filter(|at| at[0] < 9.9 || at[1] < -2.0)
        .collect();
    let model = [
        triangles([-10.0, -10.0, 0.0, 10.0, -2.0, 9.0]),
        triangles([-10.0, -2.0, 0.0, 10.2, 10.0, 9.0]),
    ]
    .concat();
    let text = tried(points, &[], &model);
    assert_eq!(side(&text, "+x"), "+0.00", "{text}");
    assert_eq!(
        no_line(&text),
        Some("  no line: +x 1 of 2 walls (12 m); nothing tells of these: slices, ask near"),
        "{text}"
    );
    // with a line for each there is nothing to tell
    let text = tried(points_on(block(0.0, 9.0)), &[], &triangles(block(0.0, 9.0)));
    assert!(!text.contains("no line"), "{text}");
}

#[test]
fn a_neighbour_excuses_a_wall_only_when_it_is_as_high() {
    // the points have the wall 0.4 m in, as its inner face would be
    let own = points_on(block(-0.4, 12.0));
    let line = [10.0, -10.0, 20.0, 10.0];
    let of = |top: f64| {
        let theirs = points_on([10.2, -10.0, 0.0, 20.0, 10.0, top]);
        let points = [own.clone(), theirs].concat();
        tried(points, &[line], &triangles(block(0.0, 12.0)))
    };
    let text = of(3.0);
    assert_eq!(walls_off(&text), [("+x", -0.4)], "{text}");
    let text = of(12.0);
    assert!(walls_off(&text).is_empty(), "{text}");
    assert!(text.contains("  +x: by a neighbour, so the points show"));
}

#[test]
fn a_wall_with_the_model_before_it_is_not_told() {
    // a leaf stands 0.8 m before the block, and the points have a line between the two
    let model = [
        triangles([-10.0, -10.0, 0.0, 8.6, 10.0, 12.0]),
        triangles([9.4, -10.0, 0.0, 10.0, 10.0, 12.0]),
    ]
    .concat();
    let between = points_on([-10.0, -10.0, 0.0, 8.95, 10.0, 12.0]);
    let points = [points_on(block(0.0, 12.0)), between].concat();
    let text = tried(points, &[], &model);
    assert!(walls_off(&text).is_empty(), "{text}");
    assert_eq!(side(&text, "+x"), "+0.00", "{text}");
}

#[test]
fn a_point_counts_for_the_wall_it_is_nearest_to() {
    // two wings 1.45 m apart: the wall across the gap is no second line
    let wings = [
        [-10.0, -10.0, 0.0, 0.0, 10.0, 12.0],
        [1.45, -10.0, 0.0, 10.0, 10.0, 12.0],
    ];
    let model = wings.map(triangles).concat();
    let text = tried(wings.map(points_on).concat(), &[], &model);
    assert!(!text.contains("no line"), "{text}");
    assert_eq!(side(&text, "-x"), "+0.00", "{text}");
}

#[test]
fn the_wall_round_the_corner_is_no_second_line() {
    // a wing 3 m wide whose long walls are drawn 0.45 m too far out
    let points = points_on([0.0, 0.45, 0.0, 10.0, 2.55, 12.0]);
    let text = tried(points, &[], &triangles([0.0, 0.0, 0.0, 10.0, 3.0, 12.0]));
    assert_eq!(side(&text, "+x"), "+0.00", "{text}");
}

/// A block round a court, each wall wound to have the solid on its left.
fn round_a_court(half: f64) -> Vec<Triangle> {
    let ring = |half: f64| [[-half, -half], [half, -half], [half, half], [-half, half]];
    let (outer, inner) = (ring(15.0), ring(half));
    let at = |[x, y]: [f64; 2], z: f64| [x, y, z];
    let mut faces = Vec::new();
    for k in 0..4 {
        let next = (k + 1) % 4;
        let [a, b] = [outer[k], outer[next]];
        let [c, d] = [inner[next], inner[k]];
        faces.push([at(a, 0.0), at(b, 0.0), at(b, 12.0), at(a, 12.0)]);
        faces.push([at(c, 0.0), at(d, 0.0), at(d, 12.0), at(c, 12.0)]);
        faces.push([at(a, 12.0), at(b, 12.0), at(c, 12.0), at(d, 12.0)]);
    }
    triangles_of(&faces)
}

#[test]
fn the_walls_of_a_court_are_told_as_others_are() {
    let mut points = points_on([-15.0, -15.0, 0.0, 15.0, 15.0, 12.0]);
    points.retain(|[x, y, _]| x.abs() > 5.0 || y.abs() > 5.0);
    let court = points_on([-5.0, -5.0, 0.0, 5.0, 5.0, 12.0]);
    points.extend(court.into_iter().filter(|at| at[2] < 12.0));
    // drawn too large, the points of its walls stand out of the model's, and too small in it
    for by in [-0.5, 0.0, 0.5] {
        let text = tried(points.clone(), &[], &round_a_court(5.0 + by));
        let off = walls_off(&text);
        assert_eq!(off.len(), if by == 0.0 { 0 } else { 4 }, "{by}: {text}");
        assert!(off.iter().all(|wall| (wall.1 - by).abs() < 0.05), "{text}");
    }
}

#[test]
fn a_turned_wall_is_told_as_others_are() {
    for degrees in [17.0f64, 45.5, 100.0, 211.0, 304.0] {
        let (sin, cos) = degrees.to_radians().sin_cos();
        let turned = |[x, y, z]: [f64; 3]| [x * cos - y * sin, x * sin + y * cos, z];
        let points: Vec<_> = points_on(block(0.0, 12.0))
            .into_iter()
            .map(turned)
            .collect();
        for out in [-0.5, 0.0, 0.5] {
            let model: Vec<Triangle> = triangles(block(out, 12.0))
                .into_iter()
                .map(|corners| corners.map(turned))
                .collect();
            let text = tried(points.clone(), &[], &model);
            let off = walls_off(&text);
            assert_eq!(off.len(), usize::from(out != 0.0), "{degrees}: {text}");
            let is_near = |by: f64| (by + out).abs() < 0.05;
            assert!(off.iter().all(|wall| is_near(wall.1)), "{degrees}: {text}");
        }
    }
}
