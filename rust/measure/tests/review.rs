//! What a review is told of a model: the walls that are off, those that nothing tells of, and what
//! was not measured. Never an error of the model.

mod scenes;

use scenes::{BOX, Solid, points_on, site, surveyed, triangles};
use sfh_measure::{Cloud, ToReview, Triangle, plan_outline, to_review};

fn reviewed(points: Vec<[f64; 3]>, model: &[Triangle]) -> ToReview {
    let (site, all) = (site(&[]), surveyed(points));
    let cloud = Cloud::of(all.clone(), &site, &[plan_outline(model)]);
    to_review(&cloud, &all, &site, model)
}

#[test]
fn a_wall_that_is_off_is_told_with_its_place_and_its_heights() {
    let [_, y0, z0, x1, y1, z1] = BOX;
    let told = reviewed(points_on(BOX), &triangles([-9.0, y0, z0, x1, y1, z1]));
    let [off] = &told.walls_off[..] else {
        panic!("{:?}", told.walls_off);
    };
    // the points stand 1 m outside
    assert_eq!((off.side, off.by_neighbour), ("-x", false));
    assert!((off.off_m - 1.0).abs() < 0.05, "{}", off.off_m);
    assert!((off.length_m - 20.0).abs() < 0.1, "{}", off.length_m);
    assert!(off.z[0] < 5.0 && off.z[1] > 45.0, "{:?}", off.z);
    assert_eq!(off.bounds, [-9.0, -10.0, -9.0, 10.0]);
    assert!(told.by_side.contains("-x +1.00"), "{}", told.by_side);
    assert!(told.unmeasured.is_none());
}

#[test]
fn a_right_wall_is_in_the_numbers_alone_and_one_without_points_is_counted() {
    let told = reviewed(points_on(BOX), &triangles(BOX));
    assert!(told.walls_off.is_empty());
    assert!(told.no_line.is_empty(), "{:?}", told.no_line);
    assert!(told.patches.is_empty() && told.past_support.is_none());
    // no point of the wall at +y but by its top
    let blind = points_on(BOX).into_iter();
    let blind = blind.filter(|[_, y, z]| *y < 9.99 || *z >= 50.0);
    let told = reviewed(blind.collect(), &triangles(BOX));
    let [none] = &told.no_line[..] else {
        panic!("{:?}", told.no_line);
    };
    assert_eq!((none.side, none.without, none.of), ("+y", 1, 1));
    assert!((none.length_m - 20.0).abs() < 0.1);
}

#[test]
fn a_model_under_the_height_that_counts_is_said_to_be_not_measured() {
    let low: Solid = [-10.0, -10.0, 0.0, 10.0, 10.0, 3.2];
    let told = reviewed(points_on(low), &triangles(low));
    let why = told.unmeasured.unwrap();
    assert!(why.contains("z 3.2") && why.contains("4.0 m"), "{why}");
    // a roof alone has no point on a wall
    let roof = points_on(BOX).into_iter().filter(|at| at[2] >= 50.0);
    let told = reviewed(roof.collect(), &triangles(BOX));
    let why = told.unmeasured.unwrap();
    assert!(why.starts_with("the walls were not measured"), "{why}");
}

#[test]
fn a_model_that_the_points_show_little_of_is_told_so() {
    let ground: Vec<[f64; 3]> = points_on([-10.0, -10.0, -1.0, 10.0, 10.0, 0.05]);
    let unseen = reviewed(ground, &triangles(BOX)).unseen;
    assert!(unseen > 0.99, "{unseen}");
    let seen = reviewed(points_on(BOX), &triangles(BOX)).unseen;
    assert!(seen < 0.01, "{seen}");
}
