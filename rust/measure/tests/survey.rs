//! What the points answer when they are asked: near a wall line, in a box, a height at a place and a
//! section, on a box with walls at 8 m to every side and its roof at 50 m.

mod scenes;

use scenes::{Solid, points_on, site, surveyed, with_strays};
use serde_json::{Value, json};
use sfh_measure::{Cloud, Points, Question, answer};

const SMALL: Solid = [-8.0, -8.0, 0.0, 8.0, 8.0, 50.0];

fn cloud() -> Cloud {
    Cloud::of(surveyed(points_on(SMALL)), &site(&[]), &[])
}

fn near(from: [f64; 2], to: [f64; 2]) -> Question {
    Question::Near {
        from,
        to,
        z: None,
        within: 0.5,
    }
}

fn number(value: &Value) -> f64 {
    value
        .as_f64()
        .unwrap_or_else(|| panic!("{value} is no number"))
}

fn assert_close(value: &Value, wanted: f64, within: f64) {
    let found = number(value);
    assert!((found - wanted).abs() <= within, "{found}, not {wanted}");
}

#[test]
fn the_points_near_a_line_say_where_the_wall_is() {
    let cloud = cloud();
    let told = answer(&cloud, &near([8.0, -6.0], [8.0, 6.0])).unwrap();
    assert_eq!(told["evidence"], "lidar");
    assert_close(&told["offset"]["median"], 0.0, 0.02);
    assert_close(&told["offset"]["p10"], 0.0, 0.02);
    assert_close(&told["offset"]["p90"], 0.0, 0.15);
    assert_close(&told["zRange"][1], 50.0, 0.0);
    assert_close(&told["alongRange"][0], 0.0, 0.31);
    assert_close(&told["alongRange"][1], 12.0, 0.31);
    // 40 columns of the wall, 167 high, and two rows of the roof
    assert_eq!(told["count"], 40 * 167 + 2 * 40);

    // a line 0.2 m outside the wall: it is on the left of one that runs along +y
    let told = answer(&cloud, &near([8.2, -6.0], [8.2, 6.0])).unwrap();
    assert_close(&told["offset"]["median"], 0.2, 0.02);
    let told = answer(&cloud, &near([8.2, 6.0], [8.2, -6.0])).unwrap();
    assert_close(&told["offset"]["median"], -0.2, 0.02);

    let banded = Question::Near {
        from: [8.0, -6.0],
        to: [8.0, 6.0],
        z: Some([10.0, 20.0]),
        within: 0.5,
    };
    let told = answer(&cloud, &banded).unwrap();
    let (low, high) = (number(&told["zRange"][0]), number(&told["zRange"][1]));
    assert!(
        (10.0..10.31).contains(&low) && (19.7..=20.0).contains(&high),
        "{told}"
    );
    assert_eq!(told["count"].as_u64().unwrap() % 40, 0);
}

#[test]
fn a_box_says_how_many_points_it_holds_and_where() {
    let cloud = cloud();
    let asked = Question::Box {
        low: [-1.0, -1.0, 45.0],
        high: [1.0, 1.0, 55.0],
    };
    let told = answer(&cloud, &asked).unwrap();
    assert_eq!(told["evidence"], "lidar");
    assert_eq!(told["count"], 49); // of the roof alone, seven by seven
    assert_eq!(
        told["heights"],
        json!({ "p5": 50.0, "median": 50.0, "p95": 50.0 })
    );
    for k in 0..2 {
        assert_close(&told["bounds"]["low"][k], -0.8, 0.0);
        assert_close(&told["bounds"]["high"][k], 1.0, 0.0);
    }
    assert_eq!(told["bounds"]["low"][2], 50.0);
    // a wall's heights are spread evenly
    let asked = Question::Box {
        low: [7.5, -5.0, 10.0],
        high: [8.5, 5.0, 20.0],
    };
    let heights = &answer(&cloud, &asked).unwrap()["heights"];
    assert_close(&heights["p5"], 10.5, 0.4);
    assert_close(&heights["median"], 15.0, 0.4);
    assert_close(&heights["p95"], 19.5, 0.4);
}

#[test]
fn a_height_is_told_at_a_place_and_none_where_nothing_stands() {
    let cloud = cloud();
    let at = |at: [f64; 2]| answer(&cloud, &Question::Height { at, radius: 0.5 }).unwrap();
    let told = at([0.0, 0.0]);
    assert_eq!(told["evidence"], "lidar");
    assert_eq!(
        (&told["highest"], &told["median"]),
        (&json!(50.0), &json!(50.0))
    );
    assert!(told["count"].as_u64().unwrap() > 5);
    let told = at([40.0, 40.0]);
    assert_eq!(told["count"], 0);
    assert_eq!(
        (&told["highest"], &told["median"]),
        (&Value::Null, &Value::Null)
    );
}

#[test]
fn a_section_is_the_plan_at_a_height() {
    let cloud = cloud();
    let told = answer(&cloud, &Question::Section { z: 20.0, half: 0.5 }).unwrap();
    assert_eq!(told["evidence"], "lidar");
    assert_close(&told["area"], 256.0, 8.0);
    let outlines = told["outlines"].as_array().unwrap();
    assert_eq!(outlines.len(), 1);
    for corner in outlines[0].as_array().unwrap() {
        let [x, y] = [number(&corner[0]), number(&corner[1])];
        assert!((x.abs().max(y.abs()) - 8.0).abs() < 0.31, "{corner}");
        assert_eq!((x * 10.0).round() / 10.0, x);
    }
    // 54 columns on each of four walls, at 19.5, 19.8, 20.1 and 20.4 m
    assert_eq!(told["count"], 4 * 4 * 54);
    let above = answer(&cloud, &Question::Section { z: 60.0, half: 0.5 }).unwrap();
    assert_eq!((&above["count"], &above["area"]), (&json!(0), &json!(0.0)));
    assert_eq!(above["outlines"], json!([]));
    // under the ground every cell with a point counts, and none without
    let under = answer(&cloud, &Question::Section { z: -5.0, half: 0.5 }).unwrap();
    assert_eq!(
        (&under["count"], &under["area"]),
        (&json!(0), &told["area"])
    );
}

#[test]
fn a_court_is_a_hole_in_a_section() {
    let mut points: Vec<_> = points_on(SMALL)
        .into_iter()
        .filter(|at| at[0].abs().max(at[1].abs()) >= 4.0)
        .collect();
    let court = points_on([-4.0, -4.0, 0.0, 4.0, 4.0, 50.0]);
    points.extend(court.iter().filter(|at| at[2] < 50.0));
    let cloud = Cloud::of(surveyed(points), &site(&[]), &[]);
    let told = answer(&cloud, &Question::Section { z: 20.0, half: 0.5 }).unwrap();
    assert_eq!(told["outlines"].as_array().unwrap().len(), 1);
    assert_eq!(told["holes"].as_array().unwrap().len(), 1);
    assert_close(&told["area"], 256.0 - 64.0, 14.0);
}

#[test]
fn strays_and_noise_are_in_no_answer() {
    let on_box = points_on(SMALL);
    let mut xyz = with_strays(&on_box, 20);
    xyz.push([0.0, 0.0, 70.0]);
    // enough noise about one place to be no stray
    xyz.extend((0..40).map(|k| [0.01 * f64::from(k), 0.0, 60.0]));
    let mut noise = vec![false; xyz.len()];
    noise[on_box.len() + 21..].fill(true);
    let with = Cloud::of(std::sync::Arc::new(Points { xyz, noise }), &site(&[]), &[]);
    let without = cloud();
    let asked = [
        near([-8.0, 15.0], [18.0, 15.0]),
        near([8.0, -6.0], [8.0, 6.0]),
        Question::Box {
            low: [-50.0, -50.0, -10.0],
            high: [80.0, 80.0, 200.0],
        },
        Question::Height {
            at: [0.0, 0.0],
            radius: 0.5,
        },
        Question::Section { z: 20.0, half: 0.5 },
    ];
    for question in asked {
        let answers = [&with, &without].map(|cloud| answer(cloud, &question).unwrap());
        assert_eq!(answers[0], answers[1], "{question:?}");
    }
}

#[test]
fn a_question_with_odd_numbers_is_refused_and_says_why() {
    let cloud = cloud();
    let with = |z: Option<[f64; 2]>, within: f64| Question::Near {
        from: [8.0, -6.0],
        to: [8.0, 6.0],
        z,
        within,
    };
    let height = |at: [f64; 2], radius: f64| Question::Height { at, radius };
    let section = |z: f64, half: f64| Question::Section { z, half };
    let boxed = |low: [f64; 3], high: [f64; 3]| Question::Box { low, high };
    let odd = [
        (
            near([1.0, 2.0], [1.0, 2.0]),
            "from and to are the same place",
        ),
        (near([f64::NAN, 2.0], [1.0, 2.0]), "from is NaN"),
        (near([0.0, 2.0], [1.0, f64::INFINITY]), "to is inf"),
        (near([0.0, 2.0], [1e300, 2.0]), "to is 1000000"),
        (with(None, 0.0), "within is 0"),
        (with(None, f64::NAN), "within is NaN"),
        (with(Some([20.0, 10.0]), 0.5), "z 20 is above z 10"),
        (with(Some([f64::NAN, 10.0]), 0.5), "z is NaN"),
        (
            boxed([0.0, 5.0, 0.0], [1.0, 4.0, 1.0]),
            "low 5 is above high 4 along y",
        ),
        (boxed([0.0, 0.0, f64::NAN], [1.0; 3]), "low is NaN"),
        (height([0.0, 0.0], 0.0), "radius is 0"),
        (height([0.0, 0.0], -1.0), "radius is -1"),
        (height([f64::NAN, 0.0], 1.0), "at is NaN"),
        (section(20.0, 0.0), "half is 0"),
        (section(f64::NEG_INFINITY, 0.5), "z is -inf"),
    ];
    for (question, start) in odd {
        let fault = answer(&cloud, &question).unwrap_err().to_string();
        assert!(fault.starts_with(start), "{question:?}: {fault}");
    }
}

#[test]
fn a_cloud_of_no_points_answers_with_nothing() {
    let cloud = Cloud::of(surveyed(vec![]), &site(&[]), &[]);
    let told = answer(&cloud, &near([8.0, -6.0], [8.0, 6.0])).unwrap();
    assert_eq!(told["count"], 0);
    assert_eq!(
        (&told["offset"], &told["zRange"]),
        (&Value::Null, &Value::Null)
    );
    let everywhere = Question::Box {
        low: [-9.0; 3],
        high: [9.0; 3],
    };
    let told = answer(&cloud, &everywhere).unwrap();
    assert_eq!(
        (&told["bounds"], &told["heights"]),
        (&Value::Null, &Value::Null)
    );
    let told = answer(&cloud, &Question::Section { z: 5.0, half: 0.5 }).unwrap();
    assert_eq!(
        (&told["area"], &told["outlines"]),
        (&json!(0.0), &json!([]))
    );
}
