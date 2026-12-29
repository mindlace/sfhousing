//! What the points answer when they are asked: near a wall line, in a box, a height at a place and a
//! section, on a box with walls at 8 m to every side and its roof at 50 m.

mod scenes;

use scenes::{BOX, Solid, points_on, site, surveyed, with_strays};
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
    let with_points = &told["withPoints"];
    assert_close(&with_points["area"], 256.0, 8.0);
    let outlines = with_points["outlines"].as_array().unwrap();
    assert_eq!(outlines.len(), 1);
    for corner in outlines[0].as_array().unwrap() {
        let [x, y] = [number(&corner[0]), number(&corner[1])];
        assert!((x.abs().max(y.abs()) - 8.0).abs() < 0.31, "{corner}");
        assert_eq!((x * 10.0).round() / 10.0, x);
    }
    // 54 columns on each of four walls, at 19.5, 19.8, 20.1 and 20.4 m
    assert_eq!(told["count"], 4 * 4 * 54);
    let above = answer(&cloud, &Question::Section { z: 60.0, half: 0.5 }).unwrap();
    let nothing = json!({ "area": 0.0, "outlines": [], "holes": [] });
    assert_eq!(above["count"], 0);
    assert_eq!(
        (&above["withPoints"], &above["filled"]),
        (&nothing, &nothing)
    );
    // under the ground every cell with a point counts, and none without
    let under = answer(&cloud, &Question::Section { z: -5.0, half: 0.5 }).unwrap();
    assert_eq!(
        (&under["count"], &under["withPoints"]["area"]),
        (&json!(0), &with_points["area"])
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
    let with_points = &told["withPoints"];
    assert_eq!(with_points["outlines"].as_array().unwrap().len(), 1);
    assert_eq!(with_points["holes"].as_array().unwrap().len(), 1);
    assert_close(&with_points["area"], 256.0 - 64.0, 14.0);
}

#[test]
fn an_answer_says_back_what_was_asked() {
    let cloud = cloud();
    let banded = Question::Near {
        from: [8.0, -6.0],
        to: [8.0, 6.5],
        z: Some([5.0, 40.0]),
        within: 0.25,
    };
    let nothing_there = Question::Box {
        low: [-2.0, -3.0, 60.0],
        high: [4.0, 5.5, 70.0],
    };
    let height = Question::Height {
        at: [1.0, -2.0],
        radius: 0.75,
    };
    let asked = [
        (
            banded,
            json!({ "from": [8.0, -6.0], "to": [8.0, 6.5], "z": [5.0, 40.0], "within": 0.25 }),
        ),
        (
            near([8.0, -6.0], [8.0, 6.0]),
            json!({ "from": [8.0, -6.0], "to": [8.0, 6.0], "z": null, "within": 0.5 }),
        ),
        // each axis from low to high, whatever order the words had
        (
            nothing_there,
            json!({ "x": [-2.0, 4.0], "y": [-3.0, 5.5], "z": [60.0, 70.0] }),
        ),
        (height, json!({ "at": [1.0, -2.0], "radius": 0.75 })),
        (
            Question::Section { z: 20.0, half: 0.5 },
            json!({ "z": 20.0, "half": 0.5 }),
        ),
    ];
    for (question, said) in asked {
        let told = answer(&cloud, &question).unwrap();
        assert_eq!(told["asked"], said, "{question:?}");
    }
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
        let answers = [&with, &without].map(|cloud| {
            let mut told = answer(cloud, &question).unwrap();
            told.as_object_mut().unwrap().remove("straysLeftOut");
            told
        });
        assert_eq!(answers[0], answers[1], "{question:?}");
    }
}

#[test]
fn near_and_box_say_how_many_strays_they_left_out() {
    // four lone points a metre apart before the +x wall, at the height the wall ends
    let lone = |points: Vec<[f64; 3]>| {
        let low = points.into_iter().filter(|at| at[2] < 30.0);
        let lone = (0..4).map(|k| [8.0, f64::from(k), 40.0]);
        Cloud::of(surveyed(low.chain(lone).collect()), &site(&[]), &[])
    };
    let cloud = lone(points_on(SMALL));
    let line = |z| Question::Near {
        from: [8.0, -6.0],
        to: [8.0, 6.0],
        z: Some(z),
        within: 0.5,
    };
    let boxed = |[low, high]: [f64; 2]| Question::Box {
        low: [7.5, -6.0, low],
        high: [8.5, 6.0, high],
    };
    for (z, strays, has_points) in [([35.0, 45.0], 4, false), ([10.0, 20.0], 0, true)] {
        for question in [line(z), boxed(z)] {
            let told = answer(&cloud, &question).unwrap();
            assert_eq!(told["straysLeftOut"], strays, "{question:?}: {told}");
            assert_eq!(told["count"].as_u64().unwrap() > 0, has_points, "{told}");
        }
    }
    // the ones over a neighbour's ground are among them
    let beside = site(&[[7.9, -20.0, 20.0, 20.0]]);
    let cloud = Cloud::of(cloud.points.clone(), &beside, &[]);
    let told = answer(&cloud, &boxed([35.0, 45.0])).unwrap();
    assert_eq!(told["straysLeftOut"], 4, "{told}");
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
            "low 5 is above high 4 along y: a box takes x0 y0 z0 x1 y1 z1, its low corner and then \
             its high one",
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
    let nothing = json!({ "area": 0.0, "outlines": [], "holes": [] });
    assert_eq!(told["withPoints"], nothing);
    assert_eq!(
        (&told["shareWithPoints"], &told["cutOffShare"]),
        (&Value::Null, &Value::Null)
    );
}

/// The box, 6 m tall, to its footprint's edge at x 10, a neighbour of 16 m against that wall, and a
/// bay 1.5 m deep on nobody's ground at y -10.
fn beside_a_taller_one() -> Cloud {
    let mut points = points_on([-10.0, -10.0, 0.0, 9.9, 10.0, 6.0]);
    points.extend(points_on([10.1, -10.0, 0.0, 16.0, 10.0, 16.0]));
    points.extend(points_on([-2.0, -11.5, 3.0, 2.0, -10.0, 5.0]));
    let site = site(&[[10.0, -10.0, 16.0, 10.0]]);
    Cloud::of(surveyed(points), &site, &[])
}

#[test]
fn a_taller_neighbours_points_are_told_apart() {
    let cloud = beside_a_taller_one();
    let at = [10.0, 0.0];
    let told = answer(&cloud, &Question::Height { at, radius: 1.0 }).unwrap();
    assert_eq!(told["highest"], 6.0);
    assert_eq!(told["neighboursHighest"], 16.0);
    assert!(told["count"].as_u64().unwrap() > 0 && told["onNeighbours"].as_u64().unwrap() > 0);
    // the middle of the roof is by no neighbour
    let middle = Question::Height {
        at: [0.0, 0.0],
        radius: 1.0,
    };
    let told = answer(&cloud, &middle).unwrap();
    assert_eq!(
        (&told["onNeighbours"], &told["neighboursHighest"]),
        (&json!(0), &Value::Null)
    );

    let along = Question::Near {
        from: [10.0, -6.0],
        to: [10.0, 6.0],
        z: Some([1.0, 20.0]),
        within: 0.15,
    };
    let told = answer(&cloud, &along).unwrap();
    // the building's own wall, to the left, and none of the other's
    assert_eq!(told["offset"]["p10"], 0.1);
    assert_eq!(told["offset"]["p90"], 0.1);
    assert_eq!(told["zRange"][1], 5.7);
    assert_eq!(told["neighboursHighest"], 16.0);
    assert!(told["onNeighbours"].as_u64() > told["count"].as_u64());

    let boxed = Question::Box {
        low: [9.0, -5.0, 0.0],
        high: [11.0, 5.0, 30.0],
    };
    let told = answer(&cloud, &boxed).unwrap();
    assert_eq!(told["bounds"]["high"], json!([9.9, 5.0, 6.0]));
    assert_eq!(told["heights"]["p95"], 6.0);
    assert_eq!(told["neighboursHighest"], 16.0);
    assert!(told["onNeighbours"].as_u64().unwrap() > 0);

    // away from the neighbour there is none of it
    let far = Question::Box {
        low: [-11.0, -5.0, 0.0],
        high: [-9.0, 5.0, 30.0],
    };
    for question in [far, near([-9.9, -6.0], [-9.9, 6.0])] {
        let told = answer(&cloud, &question).unwrap();
        assert_eq!(told["neighboursHighest"], Value::Null, "{told}");
    }

    // the bay is on nobody's ground
    let bay = Question::Height {
        at: [0.0, -11.0],
        radius: 0.4,
    };
    let told = answer(&cloud, &bay).unwrap();
    assert_eq!(
        (&told["highest"], &told["onNeighbours"]),
        (&json!(5.0), &json!(0))
    );
}

#[test]
fn a_section_counts_the_buildings_points_alone() {
    let cloud = beside_a_taller_one();
    let over = answer(&cloud, &Question::Section { z: 12.0, half: 0.5 }).unwrap();
    assert_eq!(
        (&over["count"], &over["withPoints"]["area"]),
        (&json!(0), &json!(0.0))
    );
    assert!(over["onNeighbours"].as_u64().unwrap() > 0);
}

#[test]
fn a_sparse_section_shows_what_the_filled_plan_has() {
    // a roof of bundles of points 1.75 m apart: each has company enough to be no stray
    let bundle = |k: i32| f64::from(k) * 1.75;
    let points = (-4..=4).flat_map(|row| {
        (-4..=4).flat_map(move |column| {
            (0..20).map(move |k| [bundle(column) + 0.005 * f64::from(k), bundle(row), 40.0])
        })
    });
    let cloud = Cloud::of(surveyed(points.collect()), &site(&[]), &[]);
    let told = answer(&cloud, &Question::Section { z: 30.0, half: 0.5 }).unwrap();
    let nothing = json!({ "area": 0.0, "outlines": [], "holes": [] });
    assert_eq!(told["withPoints"], nothing);
    let filled = &told["filled"];
    assert_close(&filled["area"], 225.0, 30.0);
    assert_eq!(filled["outlines"].as_array().unwrap().len(), 1);
    assert_eq!(filled["holes"], json!([]));
    assert!(number(&told["shareWithPoints"]) < 0.1, "{told}");

    // a survey of enough points: the two plans are one but for the cells by the walls
    let points = points_on(SMALL).into_iter();
    let ground = points_on([-14.0, -14.0, -1.0, 14.0, 14.0, 0.0]);
    let cloud = Cloud::of(surveyed(points.chain(ground).collect()), &site(&[]), &[]);
    let told = answer(&cloud, &Question::Section { z: 30.0, half: 0.5 }).unwrap();
    assert_close(
        &told["filled"]["area"],
        number(&told["withPoints"]["area"]),
        40.0,
    );
    assert!(number(&told["shareWithPoints"]) > 0.6, "{told}");
    // where there is no plan there is no share
    let told = answer(&cloud, &Question::Section { z: 60.0, half: 0.5 }).unwrap();
    assert_eq!(told["shareWithPoints"], Value::Null);
}

#[test]
fn a_question_past_what_was_looked_at_says_so() {
    // looked at: the footprint, a metre about it and 4 m more
    let cloud = cloud();
    let past = |question: Question| {
        let told = answer(&cloud, &question).unwrap();
        for (side, wanted) in told["lookedAt"]
            .as_array()
            .unwrap()
            .iter()
            .zip([-15.0, -15.0])
        {
            assert_close(side, wanted, 0.01);
        }
        told["reachesPastLookedAt"].as_bool().unwrap()
    };
    let height = |at: [f64; 2], radius: f64| Question::Height { at, radius };
    assert!(!past(height([0.0, 0.0], 0.5)));
    assert!(past(height([40.0, 40.0], 0.5)));
    assert!(past(height([14.0, 0.0], 2.0)));
    assert!(!past(near([8.0, -14.0], [8.0, 14.0])));
    assert!(past(near([8.0, -6.0], [8.0, 26.0])));
    // the line is within, and the strip beside it is not
    assert!(past(near([-14.8, -6.0], [-14.8, 6.0])));
    let boxed = |x0: f64, x1: f64| Question::Box {
        low: [x0, -5.0, -900.0],
        high: [x1, 5.0, 900.0],
    };
    assert!(!past(boxed(-14.0, 14.0)));
    assert!(past(boxed(0.0, 20.0)));
    assert!(past(boxed(-30.0, 30.0)));
}

#[test]
fn an_outline_on_the_limit_that_no_point_shows_is_cut_off() {
    // no street about the box: the filled plan runs a metre past the walls, to the reach's end
    let told = |points: Vec<[f64; 3]>, neighbours: &[[f64; 4]]| {
        let cloud = Cloud::of(surveyed(points), &site(neighbours), &[]);
        answer(&cloud, &Question::Section { z: 20.0, half: 0.5 }).unwrap()
    };
    let alone = told(points_on(BOX), &[]);
    assert_eq!(alone["cutOffShare"], 1.0);
    // a street on the side of -y alone shows that side's edge and no other
    let mut points = points_on(BOX);
    let street = points_on([-15.0, -15.0, -1.0, 15.0, 15.0, 0.0]);
    points.extend(street.iter().filter(|at| at[1] < -10.5 && at[2] == 0.0));
    assert_close(&told(points, &[])["cutOffShare"], 0.75, 0.03);
    // the edge towards a neighbour is the map's
    let beside = told(points_on(BOX), &[[10.0, -12.0, 16.0, 12.0]]);
    assert_close(&beside["cutOffShare"], 0.75, 0.03);
}

#[test]
fn a_section_says_how_much_of_its_outline_is_cut_off() {
    // a canopy at 20 m, 6 m wide and 4 m past the footprint's edge at x 10, and a street about it
    let mut points = points_on([-9.9, -9.9, 0.0, 9.9, 9.9, 50.0]);
    points.extend(points_on([9.9, -3.0, 19.0, 14.0, 3.0, 20.0]));
    let street = points_on([-15.0, -15.0, -1.0, 15.0, 15.0, 0.0]);
    points.extend(
        street
            .iter()
            .filter(|at| at[0].abs().max(at[1].abs()) > 10.0),
    );
    let told = |neighbours: &[[f64; 4]], z: f64| {
        let cloud = Cloud::of(surveyed(points.clone()), &site(neighbours), &[]);
        answer(&cloud, &Question::Section { z, half: 0.5 }).unwrap()
    };
    // the canopy's 6 m of the outline's 84
    let cut = told(&[], 15.0);
    assert_close(&cut["cutOffShare"], 6.0 / 84.0, 0.02);
    // over the canopy the points show where every wall ends
    assert_eq!(told(&[], 30.0)["cutOffShare"], 0.0);
    // on a neighbour's ground it is the neighbour's
    let beside = told(&[[10.0, -10.0, 16.0, 10.0]], 15.0);
    assert_eq!(beside["cutOffShare"], 0.0);
    for gone in [
        "area",
        "outlines",
        "holes",
        "lookedAt",
        "reachesPastLookedAt",
    ] {
        assert_eq!(cut.get(gone), None, "{gone}");
    }
    for plan in ["withPoints", "filled"] {
        let fields = cut[plan].as_object().unwrap().keys();
        assert_eq!(fields.collect::<Vec<_>>(), ["area", "holes", "outlines"]);
    }
}

fn no_minus_zero(value: &Value) {
    match value {
        Value::Array(values) => values.iter().for_each(no_minus_zero),
        Value::Object(fields) => fields.values().for_each(no_minus_zero),
        Value::Number(number) => assert_ne!(number.to_string(), "-0.0"),
        _ => {}
    }
}

#[test]
fn no_answer_holds_a_minus_zero() {
    // the grid's cells end at x -0.02, where the wall's cells do
    let mut site = site(&[]);
    site.footprint = scenes::ground([-10.02, -10.0, 9.98, 10.0]);
    let points = points_on([-8.0, -8.0, 0.0, -0.1, 8.0, 20.0]);
    let cloud = Cloud::of(surveyed(points), &site, &[]);
    let told = answer(&cloud, &Question::Section { z: 10.0, half: 0.5 }).unwrap();
    let corners = told["withPoints"]["outlines"][0].as_array().unwrap();
    assert!(corners.iter().any(|at| number(&at[0]) == 0.0), "{told}");
    no_minus_zero(&told);
}
