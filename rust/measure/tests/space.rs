//! The ground a shape may stand on is the one `towers check` holds it to: `spaceOf` in
//! pipeline/lib/towers/boundary.ts.

mod scenes;

use std::path::Path;

use scenes::ground;
use serde::Deserialize;
use sfh_measure::{BOUNDARY_M, Frame, Ground, LotInMap, Site, SiteInMap};

fn site(footprint: &[[f64; 4]], lots: Ground) -> Site {
    let ring = |[x0, y0, x1, y1]: [f64; 4]| vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    let rings: Vec<_> = footprint.iter().copied().map(ring).collect();
    Site {
        bid: "made".to_owned(),
        footprint: Ground::from_rings(&rings),
        neighbours: vec![],
        lots,
    }
}

fn nothing() -> Ground {
    Ground::from_rings(&[])
}

fn assert_area(ground: &Ground, wanted: f64, within: f64) {
    let area = ground.area();
    assert!((area - wanted).abs() < within, "{area}, not {wanted}");
}

#[test]
fn a_footprints_court_is_the_buildings() {
    let site = site(&[[0.0, 0.0, 20.0, 20.0], [5.0, 5.0, 15.0, 15.0]], nothing());
    assert!(!site.footprint.contains([10.0, 10.0]));
    assert_area(&site.space(), 400.0, 1e-6);
    // and so is one with a building in it
    let island = [
        [0.0, 0.0, 20.0, 20.0],
        [5.0, 5.0, 15.0, 15.0],
        [8.0, 8.0, 12.0, 12.0],
    ];
    assert_area(&self::site(&island, nothing()).space(), 400.0, 1e-6);
}

#[test]
fn a_neighbours_lot_that_the_lot_runs_round_is_not() {
    let lots = ground([-10.0, -10.0, 40.0, 40.0]).less(&ground([20.0, 20.0, 30.0, 30.0]));
    let site = site(&[[0.0, 0.0, 10.0, 10.0]], lots);
    let space = site.space();
    assert_area(&space, 2400.0, 1e-6);
    assert!(!space.contains([25.0, 25.0]));
    // the metres round it reach into the neighbour's lot too, and not to its middle
    let boundary = site.boundary();
    assert!(boundary.contains([21.9, 25.0]) && !boundary.contains([22.1, 25.0]));
    assert!(boundary.contains([-11.9, 0.0]) && !boundary.contains([-12.1, 0.0]));
    assert_eq!(BOUNDARY_M, 2.0);
}

#[test]
fn ground_shut_in_by_parts_that_meet_in_corners_is_the_buildings() {
    // four parts about a square of 10 m, each touching the next in one corner
    let parts = [
        [0.0, -5.0, 10.0, 0.0],
        [10.0, 0.0, 15.0, 10.0],
        [0.0, 10.0, 10.0, 15.0],
        [-5.0, 0.0, 0.0, 10.0],
    ];
    let site = site(&parts, nothing());
    assert!(!site.footprint.contains([5.0, 5.0]));
    let space = site.space();
    assert!(space.contains([5.0, 5.0]));
    assert_area(&space, 300.0, 0.1);
    // parts that shut nothing in stay as they are
    let two = self::site(&parts[..2], nothing()).space();
    assert_area(&two, 100.0, 1e-6);
}

/// A line of rust/golden/spaces.json, which `assayer-golden.ts spaces` wrote.
#[derive(Deserialize)]
struct Real {
    bid: String,
    frame: RealFrame,
    footprint: Vec<Vec<[f64; 2]>>,
    lots: Vec<LotInMap>,
    /// `spaceOf`'s rings, read even-odd.
    space: Vec<Vec<[f64; 2]>>,
}

#[derive(Deserialize)]
struct RealFrame {
    origin: [f64; 2],
    angle: f64,
}

#[test]
fn the_space_of_real_buildings_is_what_check_holds_them_to() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../golden/spaces.json");
    let bytes = std::fs::read(path).unwrap();
    let all: Vec<Real> = serde_json::from_slice(&bytes).unwrap();
    assert!(all.len() > 50);
    for real in all {
        let frame = Frame {
            origin: real.frame.origin,
            angle_deg: real.frame.angle,
        };
        let site = SiteInMap {
            bid: real.bid,
            ground_m: 0.0,
            shift: [0.0; 2],
            shift_doubted: false,
            origin: frame.origin,
            footprint: real.footprint,
            neighbours: vec![],
            lots: real.lots,
        };
        let site = site.in_frame(&frame);
        let (ours, theirs) = (site.space(), Ground::from_rings(&real.space));
        assert!(
            are_within(&ours, &theirs, 0.03),
            "{}: over 3 cm apart somewhere",
            site.bid
        );
    }
}

/// Whether neither has ground farther than so many metres from the other. A court, a corner or a
/// lot that one of them misses is ground, however long the way round them is.
fn are_within(one: &Ground, other: &Ground, metres: f64) -> bool {
    let past = |a: &Ground, b: &Ground| a.less(&b.buffer(metres)).area();
    past(one, other) + past(other, one) < 1e-6
}

#[test]
fn a_court_missed_on_a_large_lot_is_seen() {
    // 17 m2 is 1 mm all round this lot's 17 km
    let lot = ground([0.0, 0.0, 4250.0, 4250.0]);
    let without = lot.less(&ground([100.0, 100.0, 104.0, 104.25]));
    assert!(!are_within(&lot, &without, 0.03));
    assert!(are_within(&lot, &lot.buffer(0.02), 0.03));
}
