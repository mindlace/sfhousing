//! A building's height profile, its wall lines and its first draft: the Python tools' tests, by their
//! names and with their numbers, and what the texts say of a made box.

mod scenes;

use std::sync::Arc;

use scenes::{BOX, ground, points_on, shaken, site, surveyed};
use sfh_measure::{
    Cloud, Points, Question, Site, WallsAsked, answer, best_angle, draft, longest_side_angle,
    narrow_text, profile_text, wall_lines, walls_left_out, walls_text,
};

/// The places turned clockwise by the angle about the origin, as seen along axes turned
/// anticlockwise by it.
fn turned([x, y]: [f64; 2], degrees: f64) -> [f64; 2] {
    let (sin, cos) = degrees.to_radians().sin_cos();
    [x * cos + y * sin, y * cos - x * sin]
}

/// The box and its footprint, turned anticlockwise by 20 degrees.
fn askew() -> (Vec<[f64; 3]>, Site) {
    let points = shaken(&points_on(BOX), 0.05).into_iter().map(|[x, y, z]| {
        let [x, y] = turned([x, y], -20.0);
        [x, y, z]
    });
    let mut site = site(&[]);
    let corners = [[-10.0, -10.0], [10.0, -10.0], [10.0, 10.0], [-10.0, 10.0]];
    site.footprint = sfh_measure::Ground::from_rings(&[corners.map(|at| turned(at, -20.0)).into()]);
    (points.collect(), site)
}

#[test]
fn the_angle_is_where_the_walls_line_up() {
    let (points, site) = askew();
    let long = longest_side_angle(&site.footprint);
    assert!((long.rem_euclid(90.0) - 20.0).abs() < 1e-6, "{long}");
    let best = best_angle(surveyed(points), 18.0, &site);
    assert!((best - 20.0).abs() <= 0.25, "{best}");
}

#[test]
fn wall_lines_are_found_where_the_points_gather() {
    let walls: Vec<_> = points_on(BOX)
        .into_iter()
        .filter(|at| at[2] < 48.0)
        .collect();
    let across: Vec<f64> = walls.iter().map(|at| at[0]).collect();
    let along: Vec<f64> = walls.iter().map(|at| at[1]).collect();
    let lines = wall_lines(&across, &along);
    let outer: Vec<_> = lines.iter().filter(|line| line.at.abs() > 9.9).collect();
    let at: Vec<f64> = outer
        .iter()
        .map(|line| (line.at * 10.0).round() / 10.0)
        .collect();
    assert_eq!(at, [-10.0, 10.0]);
    assert_eq!(outer[1].runs, [(-10, 11)]); // the metre the corner is in
}

#[test]
fn a_first_draft_has_the_angle_the_top_and_the_plans_bounds() {
    let (mut points, site) = askew();
    // the ground about it: without, the roof's height would be taken a metre past the walls
    points.extend(points_on([-16.0, -16.0, -1.0, 16.0, 16.0, 0.0]));
    let draft = draft(surveyed(points), &site).unwrap();
    assert!((draft.angle - 20.0).abs() <= 0.25, "{draft:?}");
    assert!((draft.top_m - 50.0).abs() <= 0.2, "{draft:?}");
    for (found, side) in draft.bounds.iter().zip([-10.0, -10.0, 10.0, 10.0]) {
        assert!((found - side).abs() <= 0.51, "{draft:?}"); // two cells
    }
    let written = serde_json::to_value(&draft).unwrap();
    assert_eq!(written["topM"], draft.top_m);
    assert_eq!(written["bounds"].as_array().unwrap().len(), 4);
}

#[test]
fn a_building_with_no_points_is_refused() {
    let words = "the survey has no points here";
    let site = site(&[]);
    // none at all, noise alone, and points that are all past the building
    let noise = Points {
        xyz: points_on(BOX),
        noise: vec![true; points_on(BOX).len()],
    };
    let past = points_on([40.0, 40.0, 0.0, 50.0, 50.0, 20.0]);
    for points in [surveyed(vec![]), Arc::new(noise), surveyed(past)] {
        assert_eq!(draft(points.clone(), &site).unwrap_err().to_string(), words);
        let cloud = Cloud::of(points, &site, &[]);
        let profile = profile_text("b1", 0.0, &site, &cloud, 6.0);
        assert_eq!(profile.unwrap_err().to_string(), words);
        let walls = walls_text(&cloud, &asked(1.0, 20.0));
        assert_eq!(walls.unwrap_err().to_string(), words);
    }
}

/// The box, a lower block on part of its roof's place, and points past its outline.
fn stepped() -> (Vec<[f64; 3]>, Site) {
    let mut points = points_on([-10.0, -10.0, 0.0, 10.0, 10.0, 20.0]);
    points.extend(points_on([-10.0, -10.0, 20.0, 0.0, 10.0, 40.0]));
    // a tree beside it, and a wall on a neighbour's ground
    points.extend(points_on([13.0, 0.0, 10.0, 14.0, 9.0, 19.0]));
    points.extend(points_on([-10.0, -14.0, 10.0, 10.0, -13.0, 30.0]));
    (points, site(&[[-10.0, -20.0, 10.0, -12.0]]))
}

#[test]
fn a_profile_tells_the_steps_the_roofs_and_what_stands_outside() {
    let (points, site) = stepped();
    let cloud = Cloud::of(surveyed(points), &site, &[]);
    let text = profile_text("b1", 12.5, &site, &cloud, 6.0).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(
        lines[0],
        "b1  frame angle 12.5 deg, footprint 400 m2, x -10.0 to 10.0, y -10.0 to 10.0, \
         top 40.0 m (99.8% of cells)"
    );
    assert_eq!(
        lines[1],
        "  neighbour beside: 2.0 m away, drawn 50.0 m tall"
    );
    let steps: Vec<_> = lines
        .iter()
        .filter(|line| line.ends_with("  <- step"))
        .collect();
    assert_eq!(steps.len(), 1, "{text}");
    assert!(steps[0].starts_with("  25.5 "), "{text}");
    // seven heights to 37.5, and the step to 43.5 has no plan
    assert_eq!(
        lines.iter().filter(|line| line.contains(".5   ")).count(),
        7,
        "{text}"
    );
    let note = lines
        .iter()
        .find(|line| line.starts_with("  note: "))
        .unwrap();
    assert!(note.contains("in no neighbour: x 13.0 to 14.0"), "{note}");
    assert!(note.ends_with("or the footprint is wrong: look at the slices"));
    let roofs = lines.last().unwrap();
    assert!(
        roofs.starts_with("  roof heights holding the most area: "),
        "{roofs}"
    );
    assert!(
        roofs.contains("20.2 m (") && roofs.contains("40.2 m ("),
        "{roofs}"
    );
}

#[test]
fn a_step_that_is_none_is_refused() {
    let cloud = Cloud::of(surveyed(points_on(BOX)), &site(&[]), &[]);
    for step in [0.0, -6.0, f64::NAN, f64::INFINITY, 1e-9] {
        let fault = profile_text("b1", 0.0, &site(&[]), &cloud, step).unwrap_err();
        assert!(fault.to_string().starts_with("step "), "{fault}");
    }
}

fn asked(z0: f64, z1: f64) -> WallsAsked {
    WallsAsked {
        z0,
        z1,
        turn_deg: 0.0,
        tolerance_m: 0.5,
        all: false,
    }
}

#[test]
fn the_walls_of_a_box_are_four_lines_and_an_outline() {
    let points = points_on(BOX);
    let cloud = Cloud::of(surveyed(points), &site(&[]), &[]);
    let text = walls_text(&cloud, &asked(10.0, 20.0)).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    assert!(lines[0].starts_with("z 10 to 20: ") && lines[0].contains(" wall points. Lines"));
    let starts: Vec<&str> = lines[1..5].iter().map(|line| &line[..12]).collect();
    assert_eq!(
        starts,
        [
            "  x =  -10.0",
            "  x =   10.0",
            "  y =  -10.0",
            "  y =   10.0"
        ]
    );
    assert!(lines[2].ends_with("%  y -10..11"), "{text}");
    assert_eq!(
        lines[5],
        "LiDAR plan at z 15, simplified to 0.5 m, in the frame:"
    );
    assert!(
        lines[6].starts_with("  outline 4") && lines[6].contains(" m2 [["),
        "{text}"
    );
    assert_eq!(lines.len(), 7);
    // along other axes the walls are no lines
    let across = WallsAsked {
        turn_deg: 45.0,
        ..asked(10.0, 20.0)
    };
    let text = walls_text(&cloud, &across).unwrap();
    assert!(
        !text.contains("x =") && !text.contains("(turned 45) =  -10.0"),
        "{text}"
    );
}

#[test]
fn walls_well_inside_are_told_when_all_are_asked_for() {
    // a court the plan does not show: its walls end under a roof
    let mut points = points_on(BOX);
    points.extend(points_on([-4.0, -4.0, 0.0, 4.0, 4.0, 30.0]));
    let cloud = Cloud::of(surveyed(points), &site(&[]), &[]);
    let edge = walls_text(&cloud, &asked(10.0, 20.0)).unwrap();
    let all = WallsAsked {
        all: true,
        ..asked(10.0, 20.0)
    };
    let all = walls_text(&cloud, &all).unwrap();
    assert!(!edge.contains("x =    4.0"), "{edge}");
    assert!(all.contains("x =    4.0"), "{all}");
}

#[test]
fn a_court_is_told_as_a_hole() {
    let mut site = site(&[]);
    let outer = ground([-10.0, -10.0, 10.0, 10.0]);
    site.footprint = outer.less(&ground([-4.0, -4.0, 4.0, 4.0]));
    let ring = |at: &[f64; 3]| at[0].abs().max(at[1].abs()) >= 4.0;
    let mut points: Vec<_> = points_on(BOX).into_iter().filter(ring).collect();
    points.extend(
        points_on([-4.0, -4.0, 0.0, 4.0, 4.0, 50.0])
            .into_iter()
            .filter(|at| at[2] < 50.0),
    );
    let cloud = Cloud::of(surveyed(points), &site, &[]);
    let text = walls_text(&cloud, &asked(10.0, 20.0)).unwrap();
    let hole = text.lines().last().unwrap();
    assert!(hole.starts_with("  hole [["), "{text}");
}

#[test]
fn walls_asked_with_odd_numbers_are_refused() {
    let cloud = Cloud::of(surveyed(points_on(BOX)), &site(&[]), &[]);
    let odd = [
        (asked(f64::NAN, 20.0), "z0"),
        (asked(20.0, 10.0), "z0 20 is above z1 10"),
        (
            WallsAsked {
                turn_deg: f64::INFINITY,
                ..asked(1.0, 2.0)
            },
            "turn",
        ),
        (
            WallsAsked {
                tolerance_m: -1.0,
                ..asked(1.0, 2.0)
            },
            "tolerance",
        ),
    ];
    for (asked, start) in odd {
        let fault = walls_text(&cloud, &asked).unwrap_err().to_string();
        assert!(fault.starts_with(start), "{fault}");
    }
    // nothing stands there
    let text = walls_text(&cloud, &asked(200.0, 210.0)).unwrap();
    assert!(text.starts_with("z 200 to 210: 0 wall points."), "{text}");
    assert_eq!(text.lines().count(), 2);
}

/// A roof at 8 m with a wall of 1.3 m to 22 m, and a turret of 9 m2 to 40 m.
fn thin_wall() -> Cloud {
    let points = [
        points_on([-10.0, -10.0, 0.0, 10.0, 10.0, 8.0]),
        points_on([-3.0, -10.0, 0.0, -1.75, 10.0, 22.0]),
        points_on([3.0, 3.0, 0.0, 6.0, 6.0, 40.0]),
    ];
    Cloud::of(surveyed(points.concat()), &site(&[]), &[])
}

#[test]
fn what_is_under_two_metres_wide_is_left_out_and_said() {
    let cloud = thin_wall();
    // 1.25 by 20 m, and up to a cell more on each side
    let narrow = cloud.narrow_m2(15.0);
    assert!((25.0..=36.0).contains(&narrow), "{narrow}");
    assert_eq!(cloud.narrow_m2(25.0), 0.0);
    let text = narrow_text(&cloud, 6.0);
    assert!(text.contains("reaches z of them: 13.5 m ("), "{text}");
    assert_eq!(text.lines().count(), 1, "{text}");
    let left_out = walls_left_out(&cloud, &asked(12.0, 18.0));
    assert!(
        left_out.contains(" m2 of parts under 2 m wide that reach z 15: --all takes their points"),
        "{left_out}"
    );
    assert!(
        left_out.contains("not listed: 1 outline under 15 m2, 8 m2 in all: ask section 15 gives"),
        "{left_out}"
    );
    let section = answer(&cloud, &Question::Section { z: 15.0, half: 0.5 }).unwrap();
    assert_eq!(
        section["narrowLeftOut"].as_f64(),
        Some((narrow * 10.0).round() / 10.0)
    );
    // a plain box leaves out nothing
    let whole = Cloud::of(surveyed(points_on(BOX)), &site(&[]), &[]);
    let said = [
        narrow_text(&whole, 6.0),
        walls_left_out(&whole, &asked(10.0, 20.0)),
    ];
    assert_eq!(said.concat(), "");
}

#[test]
fn walls_that_the_plan_has_none_of_are_counted() {
    // the wall alone, above the roof
    let points = [
        points_on([-10.0, -10.0, 0.0, 10.0, 10.0, 8.0]),
        points_on([-3.0, -10.0, 0.0, -1.75, 10.0, 22.0]),
    ];
    let cloud = Cloud::of(surveyed(points.concat()), &site(&[]), &[]);
    let text = walls_text(&cloud, &asked(12.0, 18.0)).unwrap();
    assert!(text.contains(": 0 wall points."), "{text}");
    let count = |text: &str, start: &str, end: &str| -> usize {
        let from = text.split_once(start).unwrap().1;
        from.split_once(end).unwrap().0.parse().unwrap()
    };
    let said = walls_left_out(&cloud, &asked(12.0, 18.0));
    let in_band = count(
        &said,
        "plan's edge, but ",
        " are between the two heights: --all",
    );
    let mut all = asked(12.0, 18.0);
    all.all = true;
    let text = walls_text(&cloud, &all).unwrap();
    assert_eq!(count(&text, "18: ", " wall points"), in_band);
    assert!(in_band > 500, "{in_band}");
    assert!(!walls_left_out(&cloud, &all).contains("--all"));
}
