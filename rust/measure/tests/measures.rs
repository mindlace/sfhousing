//! How far a model lies from a building's points, what stands by its walls, and where it differs:
//! the Python tools' tests, by their names and with their numbers.

mod scenes;

use std::sync::Arc;

use scenes::{
    BOX, Solid, grown, points_on, shaken, site, surveyed, triangles, uniform, with_strays,
};
use sfh_measure::{
    Cloud, Errors, Measured, Patch, PatchKind, PatchLimits, Points, REVIEW_LIMITS, Support,
    TRY_LIMITS, Triangle, Tried, Version, WallsAndRoofs, differences, past_support, patches,
    plan_outline, score_report, try_report, without_places,
};

/// How far a pinned number may be from the Python's.
const OF_THE_PYTHON: f64 = 0.02;
const RAISE_THE_RULES: &str =
    "a measure changed: raise REVIEW_RULES in pipeline/lib/towers/review.ts";

fn close(a: f64, b: f64, within: f64) -> bool {
    (a - b).abs() <= within
}

fn bounds_of(points: &[[f64; 3]]) -> [f64; 4] {
    let mut bounds = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
    for &[x, y, _] in points {
        bounds = [
            bounds[0].min(x),
            bounds[1].min(y),
            bounds[2].max(x),
            bounds[3].max(y),
        ];
    }
    bounds
}

/// The errors with every point taken as the building's.
fn errors_of_all(points: Vec<[f64; 3]>, model: &[Triangle]) -> Errors {
    let mut everywhere = site(&[]);
    everywhere.footprint = scenes::ground(bounds_of(&points));
    let cloud = Cloud::of(surveyed(points), &everywhere, &[]);
    WallsAndRoofs::of(&cloud).errors(model)
}

fn box_errors(model: Solid) -> Errors {
    errors_of_all(points_on(BOX), &triangles(model))
}

#[test]
fn a_perfect_model_scores_zero() {
    let e = box_errors(BOX);
    assert!(e.wall.unwrap() < 0.02 && e.roof.unwrap() < 0.02);
    assert_eq!((e.wall_near, e.roof_near), (Some(100.0), Some(100.0)));
}

#[test]
fn a_wall_half_a_metre_out_shows_in_wall_error_only() {
    let e = box_errors(grown(BOX, 0.5));
    assert!(close(e.wall.unwrap(), 0.5, 0.05) && e.roof.unwrap() < 0.05);
    assert!(close(e.wall_median.unwrap(), 0.5, 0.05));
}

#[test]
fn a_roof_too_low_shows_in_roof_error() {
    let mut low = BOX;
    low[5] -= 2.0;
    let e = box_errors(low);
    assert!(close(e.roof.unwrap(), 2.0, 0.1) && e.wall.unwrap() < 0.1);
    assert_eq!(e.roof_near, Some(0.0));
}

#[test]
fn errors_are_capped_at_five_metres() {
    let e = box_errors([-50.0, -50.0, -40.0, 50.0, 50.0, 90.0]);
    assert!(close(e.wall.unwrap(), 5.0, 1e-9) && close(e.roof.unwrap(), 5.0, 1e-9));
    assert!(e.wall_median.unwrap() > 30.0); // a median is not
}

fn roof_only() -> Vec<[f64; 3]> {
    let mut points = points_on(BOX);
    points.retain(|at| at[2] == 50.0);
    points
}

#[test]
fn no_points_is_not_a_perfect_score() {
    let cloud = Cloud::of(surveyed(roof_only()), &site(&[]), &[]);
    let e = WallsAndRoofs::of(&cloud).errors(&triangles(grown(BOX, 3.0)));
    assert_eq!((e.wall, e.wall_median, e.wall_near), (None, None, None));
    assert!(e.roof.unwrap() < 0.02);
    assert_eq!(e.roof_near, Some(100.0));
}

#[test]
fn nothing_to_measure_gives_no_error_and_no_panic() {
    let empty = Cloud::of(surveyed(vec![]), &site(&[]), &[]);
    let measured = WallsAndRoofs::of(&empty);
    let e = measured.errors(&triangles(BOX));
    assert_eq!((e.wall, e.roof), (None, None));
    assert_eq!(e.surface_far, Some(100.0)); // all of the surface is far from any point
    let cloud = Cloud::of(surveyed(points_on(BOX)), &site(&[]), &[]);
    let e = WallsAndRoofs::of(&cloud).errors(&[]);
    assert_eq!((e.wall, e.roof, e.surface_far), (None, None, None));
    assert!(differences(&empty, &[], 1.0, 4.0).is_empty());
    for cloud in [&empty, &cloud] {
        let (text, _) = score_report(cloud, &cloud.points, &site(&[]), &[], Some(&[]));
        assert!(!text.contains("NaN") && !text.contains("inf"), "{text}");
        let text = try_report(cloud, &site(&[]), &[], false).text;
        assert!(!text.contains("NaN"), "{text}");
    }
}

#[test]
fn a_wall_no_point_stands_by_is_far() {
    assert!(box_errors(BOX).surface_far.unwrap() < 1.0);
    let far = triangles([30.0, 30.0, 0.0, 50.0, 50.0, 50.0]);
    let both = [triangles(BOX), far].concat();
    let e = errors_of_all(points_on(BOX), &both);
    assert!(e.surface_far.unwrap() > 40.0);
}

#[test]
fn points_outside_the_reach_do_not_count() {
    let shed = points_on([14.0, -10.0, 0.0, 18.0, 10.0, 8.0]);
    let all = [points_on(BOX), shed].concat();
    let cloud = Cloud::of(surveyed(all.clone()), &site(&[]), &[]);
    let e = WallsAndRoofs::of(&cloud).errors(&triangles(BOX));
    assert!(e.roof.unwrap() < 0.02);
    assert!(errors_of_all(all, &triangles(BOX)).roof.unwrap() > 0.2);
}

const FAR: Solid = [-15.0, -15.0, 0.0, 15.0, 15.0, 50.0];

fn support(points: Vec<[f64; 3]>, model: Solid, neighbours: &[[f64; 4]]) -> Option<Support> {
    past_support(&surveyed(points), &site(neighbours), &triangles(model))
}

fn topped([x0, y0, z0, x1, y1, _]: Solid, top: f64) -> Solid {
    [x0, y0, z0, x1, y1, top]
}

#[test]
fn past_support_is_near_when_the_points_stand_by_the_wall() {
    let past = support(points_on(FAR), FAR, &[]).unwrap();
    assert!(past.away_m < 0.3 && past.silent == 0.0, "{past:?}");
}

#[test]
fn past_support_is_far_when_no_point_stands_by_the_wall() {
    let past = support(points_on(BOX), FAR, &[]).unwrap();
    assert!(past.away_m > 1.0 && past.silent > 0.9, "{past:?}");
}

#[test]
fn a_wall_seen_only_at_its_top_is_supported_and_mostly_silent() {
    let mut points = points_on(FAR);
    points.retain(|at| at[2] > 38.0);
    let past = support(points, FAR, &[]).unwrap();
    assert!(past.away_m < 0.3, "{past:?}");
    assert!(close(past.silent, 33.0 / 46.0, 0.03), "{past:?}");
}

#[test]
fn a_wall_seen_on_one_side_does_not_stand_for_the_others() {
    let mut points = points_on(FAR);
    points.retain(|at| at[0] == 15.0);
    assert!(support(points, FAR, &[]).unwrap().away_m > 1.0);
}

#[test]
fn past_support_is_unknown_when_no_wall_is_a_metre_past() {
    // 0.99 m at the corners
    assert_eq!(support(points_on(BOX), grown(BOX, 0.7), &[]), None);
}

#[test]
fn past_support_with_no_point_at_all_is_far() {
    let past = support(vec![], FAR, &[]).unwrap();
    assert!(past.away_m > 1.0 && past.silent == 1.0);
}

/// From `from` to at most `to`.
fn every(from: f64, to: f64, step: f64) -> Vec<f64> {
    let count = ((to - from) / step + 1e-9) as usize + 1;
    (0..count).map(|i| from + i as f64 * step).collect()
}

/// A point at each x and y, all of one height.
fn flat(xs: &[f64], ys: &[f64], z: f64) -> Vec<[f64; 3]> {
    let line = |x: &f64| {
        let x = *x;
        ys.iter().map(move |y| [x, (*y), z])
    };
    xs.iter().flat_map(line).collect()
}

/// A point at each y and z of an upright plane.
fn upright(x: f64, ys: &[f64], zs: &[f64]) -> Vec<[f64; 3]> {
    zs.iter().flat_map(|z| flat(&[x], ys, *z)).collect()
}

/// A neighbour's flat roof under the whole of the ring 5 m about the box, and past it.
fn roof_at(z: f64) -> Vec<[f64; 3]> {
    let along = every(-20.0, 20.0, 0.3);
    let mut roof = flat(&along, &along, z);
    roof.retain(|at| at[0].abs().max(at[1].abs()) > 10.5);
    roof
}

/// What is kept of a score, read as the pipeline reads it.
fn scored(points: &Arc<Points>, today: Solid, model: Solid, beside: &[[f64; 4]]) -> Measured {
    let (site, model) = (site(beside), triangles(model));
    let cloud = Cloud::of(points.clone(), &site, &[plan_outline(&model)]);
    score_report(&cloud, points, &site, &triangles(today), Some(&model)).1
}

/// A house 10 m high with a tree over one corner, whose top is at 25 m, and what may be drawn there:
/// the house, and the plain shape, which has the tree for a tower.
#[test]
fn a_plain_shape_that_draws_the_tree_wins_with_the_tree_and_loses_without() {
    let house: Solid = [-10.0, -10.0, 0.0, 10.0, 10.0, 10.0];
    let crown: Solid = [0.0, 0.0, 14.0, 9.0, 9.0, 25.0];
    // close together, so that no cell sees the roof through the crown
    let crown = [[0.0, 0.0], [0.15, 0.0], [0.0, 0.15], [0.15, 0.15]].map(|[dx, dy]| {
        let points = points_on(crown).into_iter();
        points
            .map(|[x, y, z]| [x + dx, y + dy, z])
            .collect::<Vec<_>>()
    });
    let points = surveyed([points_on(house), crown.concat()].concat());
    let model = triangles(house);
    // a little too wide and too high, and the tree on it
    let today = [
        triangles(grown([-10.0, -10.0, 0.0, 10.0, 10.0, 10.5], 0.2)),
        triangles([0.0, 0.0, 10.0, 9.0, 9.0, 25.0]),
    ]
    .concat();
    let site = site(&[]);
    let outline = [plan_outline(&model)];
    let cloud = Cloud::of(points.clone(), &site, &outline);
    let errors = |cloud: &Cloud, points: &Points| {
        let versions = score_report(cloud, points, &site, &today, Some(&model))
            .1
            .versions;
        let of = |version: &Version| [version.wall_m.unwrap(), version.roof_m.unwrap()];
        (of(&versions.today), of(&versions.model.unwrap()))
    };
    let (today_all, model_all) = errors(&cloud, &points);
    assert!(today_all[0] < model_all[0] && today_all[1] < model_all[1]);

    let found = patches(&cloud, &site, &model, REVIEW_LIMITS);
    let [tree] = &found[..] else {
        panic!("{found:?}");
    };
    assert_eq!(tree.kind, PatchKind::Missing);
    let (left, own) = without_places(&points, &cloud, &[tree]);
    // each point is in one of the two, and there was no stray
    assert_eq!(left.xyz.len() + own, points.xyz.len());
    let left = Arc::new(left);
    let cloud = Cloud::of(left.clone(), &site, &outline);
    let (today_left, model_left) = errors(&cloud, &left);
    assert!(model_left[0] < today_left[0] && model_left[1] < today_left[1]);
    // but for the crown's corners, which the place rounds off
    assert!(model_left[0] < 0.1 && model_left[1] < 0.1, "{model_left:?}");

    // no place, no point
    assert_eq!(
        without_places(&points, &cloud, &[]),
        (Points::clone(&points), 0)
    );
}

#[test]
fn past_support_takes_the_points_on_a_neighbours_ground() {
    let wide = [-10.0, -10.0, 0.0, 15.0, 10.0, 50.0];
    let points = surveyed(points_on(wide));
    let measured = scored(&points, BOX, wide, &[[10.5, -20.0, 30.0, 20.0]]);
    assert!(measured.past_support_m.unwrap() < 0.3);
    // the errors keep their points: the wall on the neighbour's ground is none of them
    assert!(measured.points < points.xyz.len());
}

#[test]
fn past_support_takes_what_the_survey_calls_noise() {
    let xyz = points_on(FAR);
    let noise = xyz.iter().map(|at| at[0].abs() == 15.0).collect();
    let past = past_support(&Points { xyz, noise }, &site(&[]), &triangles(FAR));
    assert!(past.unwrap().away_m < 0.3);
}

#[test]
fn walls_past_the_footprint_with_no_points_at_all_are_not_borne_out() {
    let past = support(vec![], FAR, &[]).unwrap();
    assert_eq!((past.away_m, past.silent), (12.0, 1.0));
}

#[test]
fn a_wall_through_a_neighbours_block_is_not_borne_out_by_its_roof() {
    // the block's roof is at 50 m: the walls end under it, at it and over it
    for top in [30.0, 50.0, 80.0] {
        let points = [points_on(BOX), roof_at(50.0)].concat();
        let past = support(points.clone(), topped(FAR, top), &[]).unwrap();
        assert!(past.away_m > 1.0, "{top}: {past:?}");
        // nor when its ground is known
        let past = support(points, topped(FAR, top), &[[-20.0, -20.0, 20.0, 20.0]]).unwrap();
        assert!(past.away_m > 1.0, "{top}: {past:?}");
    }
}

#[test]
fn a_glass_wall_seen_only_along_its_top_edge_is_supported() {
    let mut points = points_on(FAR);
    points.retain(|at| at[2] >= 49.5);
    assert!(support(points.clone(), FAR, &[]).unwrap().away_m < 0.3);
    // a wall that goes on up past the edge the points draw is not
    assert!(support(points, topped(FAR, 58.0), &[]).unwrap().away_m > 1.0);
}

const BESIDE: [f64; 4] = [10.5, -20.0, 30.0, 20.0];
/// Its wall at x 11.3 stands against the neighbour's.
const BLIND: Solid = [-10.0, -10.0, 0.0, 11.3, 10.0, 50.0];

/// The box with its roof at 50 m out to `roof_to`, less the `gap`, and the neighbour's wall at
/// x 12.2, seen from a metre over the roof: the blind wall between them is hidden from above.
fn beside_a_taller_wall(roof_to: f64, gap: (f64, f64), wall_to: f64) -> Vec<[f64; 3]> {
    let ys = every(-10.0, 10.0, 0.25);
    let mut xs = every(-9.9, roof_to, 0.2);
    xs.retain(|x| *x < gap.0 || *x > gap.1);
    let zs = every(51.0, wall_to - 0.5, 0.5);
    [
        points_on(BOX),
        flat(&xs, &ys, 50.0),
        upright(12.2, &ys, &zs),
    ]
    .concat()
}

const NO_GAP: (f64, f64) = (0.0, 0.0);

fn blind_support(points: &[[f64; 3]], top: f64, neighbours: &[[f64; 4]]) -> f64 {
    let past = support(points.to_vec(), topped(BLIND, top), neighbours);
    past.unwrap().away_m
}

#[test]
fn a_blind_wall_is_borne_out_by_the_roof_that_runs_to_the_neighbours_wall() {
    let points = beside_a_taller_wall(11.3, NO_GAP, 100.0);
    assert!(blind_support(&points, 50.0, &[]) > 1.0);
    assert!(blind_support(&points, 50.0, &[BESIDE]) < 0.5);
    let measured = scored(&surveyed(points), BOX, BLIND, &[BESIDE]);
    assert!(measured.past_support_m.unwrap() < 0.5);
    assert!(measured.past_silent_share.unwrap() > 0.7); // no point of the wall itself
}

#[test]
fn the_neighbours_wall_bears_out_no_wall_made_up_beside_it() {
    let whole = beside_a_taller_wall(11.3, NO_GAP, 100.0);
    for (why, points, top) in [
        (
            "the roof ends at the footprint",
            beside_a_taller_wall(10.0, NO_GAP, 100.0),
            50.0,
        ),
        (
            "the roof has a gap",
            beside_a_taller_wall(11.3, (10.1, 11.0), 100.0),
            50.0,
        ),
        (
            "the neighbour ends just above",
            beside_a_taller_wall(11.3, NO_GAP, 53.0),
            50.0,
        ),
        ("the wall ends under the roof", whole.clone(), 35.0),
        ("the wall goes on over the roof", whole, 65.0),
    ] {
        let with = blind_support(&points, top, &[BESIDE]);
        assert_eq!(with, blind_support(&points, top, &[]), "{why}");
        // over the roof the neighbour's own wall is less than a metre off
        assert!(top > 50.0 || with > 1.0, "{why}: {with}");
    }
}

/// The support of a wall `out` m past the footprint, without the neighbours' grounds and with them.
/// The box's roof at 50 m runs on, level, on the neighbour's ground from x 10, and a taller wall
/// stands 0.8 m behind the wall drawn.
fn supports(out: f64, neighbours: &[[f64; 4]]) -> [f64; 2] {
    let ys = every(-20.0, 20.0, 0.25);
    let points = [
        points_on(BOX),
        flat(&every(10.0, 10.4 + out, 0.2), &ys, 50.0),
        upright(10.8 + out, &ys, &every(51.0, 99.5, 0.5)),
    ]
    .concat();
    let model = [-10.0, -10.0, 0.0, 10.0 + out, 10.0, 50.0];
    [&[], neighbours].map(|near| support(points.clone(), model, near).unwrap().away_m)
}

#[test]
fn a_wall_across_a_neighbours_own_roof_is_not_borne_out() {
    for out in [2.0, 3.0, 4.0, 5.0] {
        // its terrace with its tower behind, and one as tall with a taller behind
        let two = [
            [10.0, -20.0, 10.5 + out, 20.0],
            [10.5 + out, -20.0, 40.0, 20.0],
        ];
        for grounds in [&[[10.0, -20.0, 40.0, 20.0]][..], &two] {
            let [before, now] = supports(out, grounds);
            assert!(now == before && now > 1.0, "{out}: {before} and {now}");
        }
    }
}

#[test]
fn a_wall_across_a_roof_no_one_is_mapped_under_is_not_borne_out() {
    // the terrace is missing from the map, and the tower behind it is not
    for out in [1.6, 2.0, 3.0, 4.0, 5.0] {
        let [before, now] = supports(out, &[[10.5 + out, -20.0, 40.0, 20.0]]);
        assert!(now == before && now > 1.0, "{out}: {before} and {now}");
    }
}

#[test]
fn the_roof_may_run_a_metre_and_a_half_past_the_footprint() {
    let ground = [[10.0, -20.0, 40.0, 20.0]];
    let [before, now] = supports(1.4, &ground);
    assert!(before > 1.0 && now < 1.0, "{before} and {now}");
    let [before, now] = supports(1.6, &ground);
    assert!(now == before && now > 1.0, "{before} and {now}");
    // whoever the ground is mapped to
    let [before, now] = supports(1.4, &[[11.9, -20.0, 40.0, 20.0]]);
    assert!(before > 1.0 && now < 1.0, "{before} and {now}");
}

#[test]
fn every_shape_is_written_with_its_errors() {
    let measured = scored(&surveyed(points_on(BOX)), grown(BOX, 0.5), BOX, &[]);
    assert_eq!(measured.points, points_on(BOX).len());
    let written = serde_json::to_value(&measured).unwrap();
    assert!(written["pastSupportM"].is_null() && written["pastSilentShare"].is_null());
    let versions = &written["versions"];
    assert!(close(
        versions["today"]["wallM"].as_f64().unwrap(),
        0.5,
        0.05
    ));
    let model = serde_json::json!({ "wallM": 0.0, "roofM": 0.0, "triangles": 12 });
    assert_eq!(versions["model"], model);
}

#[test]
fn an_error_of_no_points_is_written_as_nothing() {
    let points = surveyed(roof_only());
    let cloud = Cloud::of(points.clone(), &site(&[]), &[]);
    let (_, measured) = score_report(&cloud, &points, &site(&[]), &triangles(BOX), None);
    let written = serde_json::to_value(&measured).unwrap();
    assert!(written["versions"]["today"]["wallM"].is_null());
    assert_eq!(written["versions"]["today"]["roofM"], 0.0);
    // no model, no line for one
    assert!(written["versions"].get("model").is_none());
}

#[test]
fn past_support_is_that_of_the_file_and_not_of_today() {
    let measured = scored(&surveyed(points_on(BOX)), grown(BOX, 9.0), FAR, &[]);
    assert!(measured.past_support_m.unwrap() > 1.0);
    assert!(measured.past_silent_share.unwrap() > 0.9);
}

/// Each number within `OF_THE_PYTHON` of the Python's, and within 0.002 of what this code gave.
fn held(measured: &[f64], python: &[f64], own: &[f64], within: f64) {
    println!("{measured:?}");
    for ((found, theirs), ours) in measured.iter().zip(python).zip(own) {
        assert!(
            close(*found, *theirs, OF_THE_PYTHON),
            "{found} here, {theirs} there"
        );
        assert!(
            close(*found, *ours, within),
            "{found}, not {ours}: {RAISE_THE_RULES}"
        );
    }
}

#[test]
fn the_measure_is_the_one_review_rules_names() {
    // a shed past the footprint seen from 8 m up, a crown, strays and a neighbour; a rough model
    let shed = [10.0, -4.0, 0.0, 14.0, 4.0, 12.0];
    let mut seen = points_on(shed);
    seen.retain(|at| at[2] > 8.0);
    let crown = points_on([-6.0, -6.0, 50.0, 6.0, 6.0, 58.0]);
    let points = shaken(&[points_on(BOX), seen, crown].concat(), 0.05);
    let near = site(&[[-30.0, -30.0, -10.0, -9.0]]);
    let outline = plan_outline(&triangles(shed));
    let cloud = Cloud::of(surveyed(with_strays(&points, 9)), &near, &[outline]);
    let kept: Vec<[f64; 3]> = (0..cloud.points.xyz.len())
        .filter(|i| cloud.counted(*i))
        .map(|i| cloud.points.xyz[i])
        .collect();
    assert_eq!(kept.len(), KEPT, "{RAISE_THE_RULES}");
    let model = [
        triangles(grown(BOX, 0.4)),
        triangles([10.0, -4.0, 0.0, 13.5, 4.0, 11.0]),
    ]
    .concat();
    let errors = errors_of_all(kept.clone(), &model);
    let past = past_support(&surveyed(kept), &site(&[]), &model).unwrap();
    let measured = [
        errors.wall.unwrap(),
        errors.roof.unwrap(),
        past.away_m,
        past.silent,
    ];
    held(&measured, &PYTHONS, &PINNED, 0.002);
}

/// What the Python gives for this very scene, whose noise is not the one of its own test.
const KEPT: usize = 56414;
const PYTHONS: [f64; 4] = [0.6511, 2.0121, 0.3323, 0.4484];
const PYTHONS_STRIPS: [f64; 2] = [0.0177, 0.0297];

/// This code's own numbers, at REVIEW_RULES 4.
const PINNED: [f64; 4] = [0.6511, 2.0121, 0.3323, 0.4484];
const PINNED_STRIPS: [f64; 2] = [0.0177, 0.0297];

/// A wall 8 m long and 10 m high past the footprint, the upward part of its normal `up`.
fn leaning(x: f64, up: f64) -> Vec<Triangle> {
    let run = 10.0 * up / (1.0 - up * up).sqrt();
    let [a, b] = [-4.0, 4.0].map(|y| [x + run, y, 8.0]);
    let [c, d] = [4.0, -4.0].map(|y| [x, y, 18.0]);
    vec![[a, b, c], [a, c, d]]
}

#[test]
fn a_surface_up_to_45_degrees_off_upright_is_a_wall_as_review_rules_names() {
    let (wall, roof) = (leaning(12.0, 0.68), leaning(30.0, 0.72));
    let mut chance = uniform();
    let mut points = Vec::new();
    for [a, b, c] in &wall {
        for _ in 0..4000 {
            let (mut s, mut t) = (chance(), chance());
            if s + t > 1.0 {
                (s, t) = (1.0 - s, 1.0 - t);
            }
            points.push([0, 1, 2].map(|k| a[k] + s * (b[k] - a[k]) + t * (c[k] - a[k])));
        }
    }
    // the points stand by the wall alone: were the roof one too, most of it would be silent
    let past = past_support(&surveyed(points), &site(&[]), &[wall, roof].concat());
    assert_eq!(
        past.expect(RAISE_THE_RULES).silent,
        0.0,
        "{RAISE_THE_RULES}"
    );
}

#[test]
fn a_point_is_held_to_the_triangles_review_rules_names() {
    // A shape cut into upright strips of 5 cm. The strip a point stands on often has its samples
    // further off than its neighbours' are, so the error rests on how many triangles are tried.
    let solid = [-2.0, -2.0, 0.0, 2.0, 2.0, 12.0];
    let edge = |i: i32| -2.0 + 4.0 * f64::from(i) / 80.0;
    let mut strips: Vec<Triangle> = (0..80)
        .flat_map(|i| triangles([edge(i), -2.0, 0.0, edge(i + 1), 2.0, 12.0]))
        .collect();
    // the strips' own walls against each other are inside the shape
    strips.retain(|[a, b, c]| !(a[0] == b[0] && b[0] == c[0] && a[0].abs() < 2.0));
    let errors = errors_of_all(points_on(solid), &strips);
    let measured = [errors.wall.unwrap(), errors.roof.unwrap()];
    held(&measured, &PYTHONS_STRIPS, &PINNED_STRIPS, 0.0005);
}

#[test]
fn an_error_no_point_measures_is_shown_as_unknown() {
    let points = surveyed(roof_only());
    let cloud = Cloud::of(points.clone(), &site(&[]), &[]);
    let today = triangles(grown(BOX, 3.0));
    let (text, _) = score_report(&cloud, &points, &site(&[]), &today, None);
    let row = text.lines().find(|line| line.starts_with("  today"));
    // the walls are 3 m out with nothing to say so; the roof is measured, and right
    let words: Vec<&str> = row.unwrap().split_whitespace().collect();
    assert_eq!(words[1..4], ["no", "points", "0.00"]);
    assert!(!text.contains("NaN"), "{text}");
}

#[test]
fn the_model_is_looked_into_when_there_is_one() {
    let points = surveyed(points_on(BOX));
    let (site, model) = (site(&[]), triangles(BOX));
    let cloud = Cloud::of(points.clone(), &site, &[]);
    let (text, _) = score_report(&cloud, &points, &site, &model, Some(&model));
    assert!(text.contains("Where the model differs") && !text.contains("run new"));
    let (text, _) = score_report(&cloud, &points, &site, &model, None);
    assert!(!text.contains("Where") && text.contains("run new"));
}

/// A block of the box's plan from `[x0, y0, x1, y1]`, at height z.
fn block([x0, y0, x1, y1]: [f64; 4], top: f64) -> Vec<Triangle> {
    triangles([x0, y0, 0.0, x1, y1, top])
}

#[test]
fn what_a_model_misses_and_adds_is_told_by_its_volume() {
    let cloud = Cloud::of(surveyed(points_on(BOX)), &site(&[]), &[]);
    // the left third 10 m too low, 5 m at the right end 4 m too high
    let model = [
        block([-10.0, -10.0, -4.0, 10.0], 40.0),
        block([-4.0, -10.0, 5.0, 10.0], 50.0),
        block([5.0, -10.0, 10.0, 10.0], 54.0),
    ]
    .concat();
    let found = differences(&cloud, &model, 1.0, 4.0);
    // the rim a metre about the footprint has the points' height and no model
    let inner = |d: &&sfh_measure::Difference| (d.model_top - 40.0).abs() < 1e-6;
    let low = found.iter().find(inner).unwrap();
    assert!(low.missing);
    assert!(close(low.survey_top, 50.0, 1e-4));
    let high = found.iter().find(|d| !d.missing).unwrap();
    assert!(close(high.area_m2, 100.0, 6.0), "{}", high.area_m2);
    assert!(close(high.volume_m3, 400.0, 24.0), "{}", high.volume_m3);
    assert!(close(high.model_top, 54.0, 1e-6));
    let [x0, y0, x1, y1] = high.bounds;
    assert!(close(x0, 5.0, 0.5) && close(x1, 10.0, 0.5));
    assert!(close(y0, -10.0, 1.0) && close(y1, 10.0, 1.0));
    assert_eq!(high.cells.len() as f64 * 0.0625, high.area_m2);
    assert!(
        found
            .windows(2)
            .all(|two| two[0].volume_m3 >= two[1].volume_m3)
    );
    // a limit over what is wrong finds nothing there
    let over = differences(&cloud, &model, 5.0, 4.0);
    assert!(over.iter().all(|d| d.missing));
    let least = differences(&cloud, &model, 1.0, 110.0);
    assert!(least.iter().all(|d| d.missing));
}

/// What `try` prints of the building in the box with these buildings beside it.
fn tried(points: Vec<[f64; 3]>, neighbours: &[[f64; 4]], model: &[Triangle]) -> String {
    let site = site(neighbours);
    let outline = plan_outline(model);
    let cloud = Cloud::of(surveyed(points), &site, &[outline]);
    try_report(&cloud, &site, model, false).text
}

/// The first line of the kind; the advice under the list is no such line.
fn line_of<'a>(text: &'a str, kind: &str) -> Option<&'a str> {
    text.lines().find(|line| line.starts_with(kind))
}

fn has_line(text: &str, start: &str, parts: &[&str]) {
    let found = line_of(text, start).unwrap_or_else(|| panic!("no {start}: {text}"));
    for part in parts {
        assert!(found.contains(part), "{part}: {found}");
    }
}

const KINDS: [&str; 5] = ["MISSING", "EXTRA", "NO POINTS", "ON A NEIGHBOUR", "WHOSE?"];

/// That the text has patches of these kinds and of no others.
fn has_kinds(text: &str, kinds: &[&str]) {
    for kind in KINDS {
        assert_eq!(
            line_of(text, kind).is_some(),
            kinds.contains(&kind),
            "{kind}: {text}"
        );
    }
}

/// The building's points, without those in the ground from (x0, y0) to (x1, y1).
fn without(points: Vec<[f64; 3]>, [x0, y0, x1, y1]: [f64; 4]) -> Vec<[f64; 3]> {
    let is_in = |[x, y, _]: &[f64; 3]| *x > x0 && *x < x1 && *y > y0 && *y < y1;
    points.into_iter().filter(|at| !is_in(at)).collect()
}

const TOUCHING: [f64; 4] = [10.0, -10.0, 20.0, 10.0];

/// The box and a neighbour of the height beside it.
fn with_neighbour(top: f64) -> Vec<[f64; 3]> {
    let [x0, y0, x1, y1] = TOUCHING;
    [points_on(BOX), points_on([x0, y0, 0.0, x1, y1, top])].concat()
}

fn to_east(x1: f64) -> Vec<Triangle> {
    let [x0, y0, z0, _, y1, z1] = BOX;
    triangles([x0, y0, z0, x1, y1, z1])
}

#[test]
fn a_part_where_the_survey_has_no_point_is_not_called_extra() {
    let hole = without(points_on(BOX), [-6.0, -6.0, 6.0, 6.0]);
    let text = tried(hole, &[], &triangles(BOX));
    has_kinds(&text, &["NO POINTS"]);
    has_line(&text, "NO POINTS", &["no point there, model top 50.0"]);
    assert!(
        text.contains("  NO POINTS: the survey does not tell: settle it by a photo"),
        "{text}"
    );
}

#[test]
fn a_low_top_is_told_as_it_is() {
    // a terrace of 1.8 m that the model has right, and then one it has 4 m too high
    let low = points_on([-10.0, -10.0, 0.0, 10.0, 0.0, 1.8]);
    let points = [low, points_on([-10.0, 0.0, 0.0, 10.0, 10.0, 50.0])].concat();
    let model = |top: f64| {
        let terrace = block([-10.0, -10.0, 10.0, 0.0], top);
        [terrace, block([-10.0, 0.0, 10.0, 10.0], 50.0)].concat()
    };
    has_kinds(&tried(points.clone(), &[], &model(1.9)), &[]);
    let text = tried(points, &[], &model(6.0));
    has_kinds(&text, &["EXTRA"]);
    has_line(&text, "EXTRA", &["survey top 1.8, model top 6.0"]);
}

#[test]
fn a_model_on_a_neighbours_ground_is_judged_by_the_points_there() {
    let wide = to_east(BOX[3] + 3.0);
    // the neighbour is lower than the model, or nothing stands there at all
    let text = tried(with_neighbour(20.0), &[TOUCHING], &wide);
    has_kinds(&text, &["ON A NEIGHBOUR"]);
    has_line(
        &text,
        "ON A NEIGHBOUR",
        &["survey top 20.0, model top 50.0; x 10.", "beside's"],
    );
    assert!(
        text.contains("  ON A NEIGHBOUR: draw the model back from there"),
        "{text}"
    );
    let text = tried(points_on(BOX), &[TOUCHING], &wide);
    has_line(&text, "ON A NEIGHBOUR", &["no point there, model top 50.0"]);
    // as tall as the model: the model may be right and the map off
    let text = tried(with_neighbour(49.4), &[TOUCHING], &wide);
    has_kinds(&text, &["WHOSE?"]);
    has_line(
        &text,
        "WHOSE?",
        &[
            "survey top 49.4, model top 50.0",
            "the ground to beside, the model",
        ],
    );
    assert!(!text.contains("draw the model back"), "{text}");
    // the model ends within the neighbour, which is as tall as it is drawn (50 m)
    let mut low = BOX;
    (low[3], low[5]) = (13.0, 30.0);
    let points = [
        points_on([-10.0, -10.0, 0.0, 10.0, 10.0, 30.0]),
        with_neighbour(50.0)
            .into_iter()
            .filter(|at| at[0] > 10.0)
            .collect(),
    ]
    .concat();
    has_kinds(
        &tried(points, &[TOUCHING], &triangles(low)),
        &["ON A NEIGHBOUR"],
    );
    // and none of it when the model ends where it should, or a little over the line
    for east in [BOX[3], BOX[3] + 0.5] {
        has_kinds(
            &tried(with_neighbour(20.0), &[TOUCHING], &to_east(east)),
            &[],
        );
    }
}

#[test]
fn a_neighbours_building_on_the_buildings_own_ground_is_not_told_to_be_added() {
    // the map takes 4 m of the neighbour into the footprint: the building ends at x 6
    let model = to_east(6.0);
    let mut own = BOX;
    own[3] = 6.0;
    let points = |top: f64| {
        [
            points_on(own),
            points_on([6.0, -10.0, 0.0, 20.0, 10.0, top]),
        ]
        .concat()
    };
    // by the height it is drawn at, 50 m, and by the points across the line
    for top in [49.5, 30.0] {
        let text = tried(points(top), &[TOUCHING], &model);
        has_kinds(&text, &["WHOSE?"]);
        let survey = format!("survey top {top:.1}, no model; x 6.");
        has_line(
            &text,
            "WHOSE?",
            &[&survey, "but beside is as high or higher by it"],
        );
    }
    // no neighbour there: it is the building's own and is missing
    let alone = tried(points(30.0), &[], &model);
    has_kinds(&alone, &["MISSING"]);
    // nor is a part of the building that is lower than the neighbour it stands by, and 6 m wide
    own[3] = 4.0;
    let wing = [
        points_on(own),
        points_on([4.0, -10.0, 0.0, 10.0, 10.0, 12.0]),
        points_on([10.3, -10.0, 0.0, 20.0, 10.0, 30.0]),
    ]
    .concat();
    has_kinds(&tried(wing, &[TOUCHING], &to_east(4.0)), &["MISSING"]);
}

#[test]
fn a_neighbours_wall_over_a_lower_part_or_not_as_high_as_it_is_not_told_to_be_added() {
    // the neighbour of 30 m has a wall 1.4 m into the footprint, over the model's 10 m or by its end
    let low = |x1: f64, top: f64| block([-10.0, -10.0, x1, 10.0], top);
    for (model, wall, told) in [
        (low(10.0, 10.0), 30.0, "model top 10.0"),
        (low(10.0, 10.0), 26.0, "model top 10.0"),
        (low(8.6, 10.0), 26.0, "no model"),
    ] {
        let points = [
            points_on([-10.0, -10.0, 0.0, 8.6, 10.0, 10.0]),
            points_on([8.6, -10.0, 0.0, 10.0, 10.0, wall]),
            points_on([10.0, -10.0, 0.0, 20.0, 10.0, 30.0]),
        ]
        .concat();
        let text = tried(points, &[TOUCHING], &model);
        has_kinds(&text, &["WHOSE?"]);
        has_line(
            &text,
            "WHOSE? narrow",
            &[&format!("survey top {wall:.1}, {told}")],
        );
    }
    // over what the neighbour reaches it is the building's
    let points = [
        points_on([-10.0, -10.0, 0.0, 8.6, 10.0, 10.0]),
        points_on([8.6, -10.0, 0.0, 10.0, 10.0, 30.0]),
        points_on([10.3, -10.0, 0.0, 20.0, 10.0, 12.0]),
    ]
    .concat();
    let text = tried(points, &[TOUCHING], &low(10.0, 10.0));
    has_line(&text, "MISSING narrow", &["survey top 30.0"]);
    assert!(
        text.contains("A neighbour's wall, a tree, a car, a canopy, a crane or a tent gives this"),
        "{text}"
    );
}

#[test]
fn a_part_that_goes_deep_is_missing_however_tall_the_neighbour_is() {
    // half of the building is gone, beside a neighbour as tall as it
    let text = tried(with_neighbour(50.0), &[TOUCHING], &to_east(0.0));
    has_kinds(&text, &["MISSING"]);
    has_line(&text, "MISSING", &["survey top 50.0, no model; x 0."]);
    // its roof is 3 m low
    let mut low = BOX;
    low[5] -= 3.0;
    let text = tried(with_neighbour(50.0), &[TOUCHING], &triangles(low));
    has_kinds(&text, &["MISSING"]);
    // 7 m between two neighbours: no place in it is 4 m from both
    let sides = [[-20.0, -10.0, -3.5, 10.0], [3.5, -10.0, 20.0, 10.0]];
    let row = [
        points_on([-3.5, -10.0, 0.0, 3.5, 10.0, 12.0]),
        points_on([-20.0, -10.0, 0.0, -3.7, 10.0, 12.0]),
        points_on([3.7, -10.0, 0.0, 20.0, 10.0, 12.0]),
    ]
    .concat();
    let text = tried(row, &sides, &block([-3.5, -10.0, 3.5, 10.0], 9.0));
    has_kinds(&text, &["MISSING"]);
    // 3 m of it by the line may be either's
    let text = tried(with_neighbour(50.0), &[TOUCHING], &to_east(7.0));
    has_kinds(&text, &["WHOSE?"]);
    assert!(
        text.contains("Add it if a photo shows that it is this building's"),
        "{text}"
    );
}

#[test]
fn a_patch_of_two_kinds_is_told_as_two() {
    // 8 m over the roof, and no point under a half of it
    let half = without(points_on(BOX), [0.5, -9.0, 9.5, 9.0]);
    let mut high = BOX;
    high[5] += 8.0;
    let text = tried(half, &[], &triangles(high));
    has_kinds(&text, &["EXTRA", "NO POINTS"]);
    has_line(&text, "EXTRA", &["survey top 50.0, model top 58.0"]);
}

#[test]
fn a_narrow_part_of_its_own_is_told_and_a_wall_out_of_place_is_not() {
    let roof = points_on([-10.0, -10.0, 0.0, 10.0, 10.0, 8.0]);
    let low = block([-10.0, -10.0, 10.0, 10.0], 8.0);
    let slab = [low.clone(), block([2.0, -9.0, 3.5, 9.0], 40.0)].concat();
    let text = tried(roof.clone(), &[], &slab);
    has_kinds(&text, &["EXTRA"]);
    has_line(
        &text,
        "EXTRA narrow",
        &["survey top 8.0, model top 40.0; x 2."],
    );
    assert!(text.contains("  narrow: under 2 m wide"), "{text}");
    // a wall of 1.3 m that the model lacks
    let wall = [roof, points_on([-10.0, -10.0, 0.0, -8.7, 10.0, 22.0])].concat();
    let text = tried(wall, &[], &low);
    has_kinds(&text, &["MISSING"]);
    has_line(&text, "MISSING narrow", &["survey top 22.0, model top 8.0"]);
    // walls half a metre and a metre and a half out, each way
    for by in [0.5, 1.5, -0.5, -1.5] {
        let text = tried(points_on(BOX), &[], &triangles(grown(BOX, by)));
        assert!(!text.contains("narrow"), "{by}: {text}");
    }
}

#[test]
fn a_side_by_a_neighbour_is_excused_only_by_the_thickness_of_a_wall() {
    // the points of the wall lie 0.3 m within the neighbour's line
    let mut own = BOX;
    own[3] = 9.5;
    let points = [
        points_on(own),
        points_on([9.8, -10.0, 0.0, 20.0, 10.0, 20.0]),
    ]
    .concat();
    let of_model = |model: &[Triangle]| tried(points.clone(), &[[9.8, -10.0, 20.0, 10.0]], model);
    let of = |east: f64| of_model(&to_east(east));
    let inner =
        "\n  +x: by a neighbour, so the points show the inner face: no reason to move the wall\n";
    let look = "\n  +x: by a neighbour: the wall may be off, or the points may be the neighbour's: settle it by a photo\n";
    // how far the wall is out, and what is said: nothing of one in place. One over the line by a metre
    // is told whatever the points say
    for (out, told) in [
        (0.0, None),
        (0.3, Some(inner)),
        (0.5, Some(inner)),
        (0.8, Some(look)),
        (1.7, Some(look)),
        (3.5, Some(look)),
        (-0.2, None),
        (-0.4, Some(look)),
    ] {
        let text = of(9.5 + out);
        for line in [inner, look] {
            assert_eq!(text.contains(line), told == Some(line), "{out}: {text}");
        }
        assert_eq!(
            text.contains("by a neighbour"),
            told.is_some(),
            "{out}: {text}"
        );
    }
    // half of the wall a wall's thickness out, and half 3 m over the line, where no point is
    let two = [to_east(9.8), block([9.0, -10.0, 13.0, 1.0], 50.0)].concat();
    let text = of_model(&two);
    assert!(text.contains(look) && !text.contains(inner), "{text}");
    let alone = tried(points_on(BOX), &[], &to_east(10.3));
    assert!(!alone.contains("by a neighbour"), "{alone}");
}

#[test]
fn a_thin_wall_on_the_line_is_not_over_it() {
    // walls 0.55 m thick round a low part, each with its outer face on a neighbour's line: a metre
    // in from their inner faces is the neighbour's ground, and none of the model stands there
    let mut own = BOX;
    (own[0], own[3]) = (-9.8, 9.8);
    let neighbours = [TOUCHING, [-20.0, -10.0, -10.0, 10.0]];
    let beside = neighbours.map(|[x0, y0, x1, y1]| points_on([x0, y0, 0.0, x1, y1, 30.0]));
    let points = [points_on(own), beside.concat()].concat();
    let model = |out: f64| {
        [
            block([-10.0, -10.0, 10.0, 10.0], 5.0),
            block([-10.0, -10.0, -9.45, 10.0], 50.0),
            block([9.45, -10.0, 10.0, 10.0], 50.0),
            // a part of the east wall this far over the line
            block([9.45, -10.0, 10.0 + out, -7.0], 50.0),
        ]
        .concat()
    };
    let inner = ": by a neighbour, so the points show the inner face: no reason to move the wall";
    let look = ": by a neighbour: the wall may be off";
    let text = tried(points.clone(), &neighbours, &model(0.0));
    assert!(text.contains(&format!("+x, -x{inner}")), "{text}");
    assert!(!text.contains(look), "{text}");
    let text = tried(points.clone(), &neighbours, &model(1.5));
    assert!(text.contains(look) && !text.contains(inner), "{text}");

    // the east wall as thin, with its south half this far over the line
    for out in [1.5, 2.5, 4.0] {
        let thin = [
            block([-10.0, -10.0, 10.0, 10.0], 5.0),
            block([-10.0, -10.0, -9.45, 10.0], 50.0),
            block([9.45, 0.0, 10.0, 10.0], 50.0),
            block([9.45 + out, -10.0, 10.0 + out, 0.0], 50.0),
        ]
        .concat();
        let text = tried(points.clone(), &neighbours, &thin);
        assert!(text.contains(&format!("\n  +x{look}")), "{out}: {text}");
        // the west wall stands where it did: the inner face of the other is none of its side's
        assert!(text.contains(&format!("\n  -x{inner}")), "{out}: {text}");
    }
}

#[test]
fn a_try_is_told_in_a_few_lines() {
    let cloud = Cloud::of(surveyed(points_on(BOX)), &site(&[]), &[]);
    let Tried {
        text,
        patches: found,
        ..
    } = try_report(&cloud, &site(&[]), &triangles(grown(BOX, 0.5)), false);
    let lines: Vec<&str> = text.lines().collect();
    assert!(lines[0].starts_with("wall 0.50 m (median 0.50), roof 0.0"));
    let count = points_on(BOX).len();
    let count = format!("on {},{:03} points", count / 1000, count % 1000);
    assert!(lines[0].ends_with(&count), "{text}");
    assert_eq!(
        lines[1],
        "walls by side, m (+ the points stand outside): +x -0.50, -x -0.50, +y -0.50, -y -0.50"
    );
    assert_eq!(found.len(), 0, "{text}");
    let off = lines[2..6]
        .iter()
        .map(|line| &line[..20])
        .collect::<Vec<_>>();
    assert!(off.contains(&"WALL OFF +x -0.50 m:"), "{text}");
    assert!(lines[6].starts_with("  WALL OFF: "), "{text}");
    assert_eq!(lines.len(), 7, "{text}");

    let roof = Cloud::of(surveyed(roof_only()), &site(&[]), &[]);
    let text = try_report(&roof, &site(&[]), &triangles(BOX), false).text;
    assert!(text.starts_with("wall no points, roof 0.00 m"), "{text}");
    assert!(text.contains("+x none, -x none, +y none, -y none"));
    // a wall that nothing was found by is not a right one
    assert!(
        text.contains("  no line: +x 1 of 1 walls (20 m), -x 1 of 1 walls (20 m), "),
        "{text}"
    );
    assert!(
        text.contains("; nothing tells of these: slices, ask near\n"),
        "{text}"
    );
}

#[test]
fn a_try_names_four_of_each_kind_and_counts_the_rest() {
    let cloud = Cloud::of(surveyed(points_on(BOX)), &site(&[]), &[]);
    // 21 m of plan, so that the metre about the footprint is no difference of its own
    let wide = [-11.5, -11.5, 11.5, 11.5];
    let mut model = block(wide, 50.0);
    for k in 0..6 {
        let x = -9.0 + 3.0 * f64::from(k);
        model.extend(block(
            [x, -8.0, x + 2.7 - 0.05 * f64::from(k), -4.0],
            55.0 + f64::from(k),
        ));
    }
    let Tried {
        text,
        patches: found,
        ..
    } = try_report(&cloud, &site(&[]), &model, false);
    assert_eq!(found.len(), 6, "{text}");
    assert!(found.iter().all(|patch| patch.kind == PatchKind::Extra));
    let named = |text: &str| {
        text.lines()
            .filter(|line| line.starts_with("EXTRA "))
            .count()
    };
    assert_eq!(named(&text), 4, "{text}");
    has_line(
        &text,
        "EXTRA ",
        &[" m2, ", " m3: survey top 50.0, model top "],
    );
    has_line(
        &text,
        "2 more EXTRA",
        &[": scripts/assay try made --all names them"],
    );
    assert_eq!(text.matches("  EXTRA: lower the part").count(), 1, "{text}");
    let text = try_report(&cloud, &site(&[]), &model, true).text;
    assert_eq!(named(&text), 6, "{text}");
    assert!(!text.contains("more EXTRA"), "{text}");
}

/// What `try` says of a 20 m square up to this height with a tree over its middle.
fn under_a_tree(model: &[Triangle], top: f64) -> String {
    let low = points_on([-10.0, -10.0, 0.0, 10.0, 10.0, top]);
    let tree = points_on([-3.0, -3.0, 6.0, 3.0, 3.0, 9.0]);
    tried([low, tree].concat(), &[], model)
}

const OUT_OF_REACH: &str = "points count over 4.0 m, so a number here would be of \
                            something else: ask height, and look at the slices\n";

#[test]
fn a_model_too_low_for_the_errors_is_not_measured_on_the_tree_over_it() {
    let low = |top| triangles([-10.0, -10.0, 0.0, 10.0, 10.0, top]);
    for top in [0.12, 3.0, 4.0] {
        let text = under_a_tree(&low(top), top);
        assert!(
            text.starts_with("wall not measured, roof not measured, on "),
            "{text}"
        );
        let why = format!("  not measured: the model ends at z {top:.1}, and {OUT_OF_REACH}");
        assert!(text.contains(&why), "{text}");
    }
    let text = under_a_tree(&low(4.2), 4.2);
    assert!(!text.contains("not measured"), "{text}");
    assert!(text.lines().next().unwrap().contains("roof 0."), "{text}");
}

#[test]
fn walls_too_low_for_the_errors_are_not_measured_and_the_roof_over_them_is() {
    // walls up to 3 m, and a roof that rises from them to a point
    let block = triangles([-10.0, -10.0, 0.0, 10.0, 10.0, 3.0]);
    let corners = [[-10.0, -10.0], [10.0, -10.0], [10.0, 10.0], [-10.0, 10.0]];
    let tent = |to: f64| {
        let slope = |k: usize| {
            let [[ax, ay], [bx, by]] = [corners[k], corners[(k + 1) % 4]];
            [[ax, ay, 3.0], [bx, by, 3.0], [0.0, 0.0, to]]
        };
        [block.clone(), (0..4).map(slope).collect()].concat()
    };
    let text = under_a_tree(&tent(7.0), 3.0);
    assert!(text.starts_with("wall not measured, roof "), "{text}");
    assert!(!text.contains("roof not measured"), "{text}");
    let why = format!("  wall not measured: the model's walls end at z 3.0, and {OUT_OF_REACH}");
    assert!(text.contains(&why), "{text}");
    // too steep for a roof: its faces are walls
    let text = under_a_tree(&tent(30.0), 3.0);
    assert!(!text.starts_with("wall not measured"), "{text}");
    let why = format!("  roof not measured: the model's roofs end at z 3.0, and {OUT_OF_REACH}");
    assert!(text.contains(&why), "{text}");
}

/// The patches of the box with a block on its roof that the points do not have.
fn with_a_block(on: [f64; 4], over_m: f64, limits: PatchLimits) -> Vec<Patch> {
    let site = site(&[]);
    let cloud = Cloud::of(surveyed(points_on(BOX)), &site, &[]);
    let [x0, y0, x1, y1] = on;
    let mut model = triangles(BOX);
    model.extend(triangles([x0, y0, BOX[5], x1, y1, BOX[5] + over_m]));
    patches(&cloud, &site, &model, limits)
}

#[test]
fn the_reviews_limits_leave_out_what_is_nearer() {
    let told = |over_m, limits| with_a_block([-4.0, -4.0, 4.0, 4.0], over_m, limits).len();
    assert_eq!((told(1.2, TRY_LIMITS), told(1.2, REVIEW_LIMITS)), (1, 0));
    assert_eq!((told(2.0, TRY_LIMITS), told(2.0, REVIEW_LIMITS)), (1, 1));
}

#[test]
fn the_reviews_limits_leave_out_what_is_smaller() {
    let told = |width, limits| with_a_block([0.0, 0.0, width, 2.5], 3.0, limits).len();
    assert_eq!((told(2.4, TRY_LIMITS), told(2.4, REVIEW_LIMITS)), (1, 0));
    assert_eq!((told(4.0, TRY_LIMITS), told(4.0, REVIEW_LIMITS)), (1, 1));
}

#[test]
fn a_patch_says_which_is_the_higher() {
    let higher = |kind, survey_top, model_top| {
        let patch = Patch {
            kind,
            narrow: false,
            area_m2: 10.0,
            volume_m3: 50.0,
            survey_top,
            model_top,
            on_neighbours_ground: false,
            neighbour: None,
            bounds: [0.0, 0.0, 2.0, 5.0],
            cells: vec![],
        };
        patch.survey_is_higher(REVIEW_LIMITS.apart_m)
    };
    assert!(higher(PatchKind::Missing, Some(9.0), 4.0));
    assert!(!higher(PatchKind::Extra, Some(4.0), 9.0));
    assert!(!higher(PatchKind::NoPoints, None, 9.0));
    assert!(higher(PatchKind::Whose, Some(9.0), 4.0));
    assert!(!higher(PatchKind::Whose, Some(4.0), 9.0));
    // of the same height but for the way it is measured
    assert!(!higher(PatchKind::Whose, Some(4.02), 4.0));
    assert!(!higher(PatchKind::Whose, Some(5.49), 4.0));
    assert!(higher(PatchKind::Whose, Some(5.5), 4.0));
}
