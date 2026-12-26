//! What the outline of a model costs, in the bytes that are asked for while it is made: a clock
//! would tell the machine's load too. A test program of its own, for its allocator.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use sfh_measure::{Triangle, plan_outline};

struct Counted;
thread_local! {
    /// By this thread: the tests run beside each other.
    static ASKED: Cell<usize> = const { Cell::new(0) };
}

unsafe impl GlobalAlloc for Counted {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        ASKED.set(ASKED.get() + layout.size());
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, block: *mut u8, layout: Layout) {
        unsafe { System.dealloc(block, layout) }
    }
}

#[global_allocator]
static COUNTED: Counted = Counted;

const SIDES: usize = 48;
const LEVELS: usize = 24;
/// More make no other case, and without the care taken they would not end: 24 took over 8 GB.
const RIDGES: usize = 5;
const RADIUS_M: f64 = 40.0;

/// Round floors over each other, each a fan of triangles. `noise` moves every corner by up to so
/// many metres, each time that a triangle has it: joined solids and turned frames leave such.
fn floors(noise: f64) -> Vec<Triangle> {
    let mut state = 1u64;
    let mut moved = |along: f64| {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        along + noise * ((state >> 40) as f64 / f64::from(1 << 23) - 1.0)
    };
    let corner = |side: usize| {
        let turn = (side % SIDES) as f64 / SIDES as f64 * std::f64::consts::TAU;
        [RADIUS_M * turn.cos(), RADIUS_M * turn.sin()]
    };
    let mut triangles = Vec::new();
    for level in 0..LEVELS {
        for side in 0..SIDES {
            // each level's fan starts at another corner, so that the levels' edges cross
            let fan = [
                corner(level),
                corner(level + side),
                corner(level + side + 1),
            ];
            triangles.push(fan.map(|[x, y]| [moved(x), moved(y), level as f64]));
        }
    }
    triangles
}

#[test]
fn corners_nanometres_apart_make_no_more_work_than_the_same_corner() {
    let work = |triangles: &[Triangle]| {
        let before = ASKED.get();
        let outline = plan_outline(triangles);
        (ASKED.get() - before, outline.area())
    };
    let (same, area) = work(&floors(0.0));
    for noise in [1e-9, 1e-8, 1e-7, 1e-6] {
        let (asked, noisy) = work(&floors(noise));
        println!("noise {noise}: {asked} bytes, {same} without; area {noisy}, {area} without");
        assert!((noisy - area).abs() < 0.01, "{noisy} and {area}");
        assert!(
            asked < 2 * same,
            "{asked} bytes, and {same} without the noise"
        );
    }
}

/// Two sides of a slanting ridge, each cut along it at places of its own, as numbers of 32 bits
/// have them: no corner of the one is a corner of the other, or quite on its edge.
fn ridges() -> Vec<Triangle> {
    const LONG_M: f64 = 37.3;
    let on = |share: f64, across: f64, level: f64| {
        let (x, y) = (LONG_M * share - across * 0.31, 11.7 * share + across);
        [x, y, level].map(|along| f64::from(along as f32))
    };
    let mut triangles = Vec::new();
    for level in 0..RIDGES {
        for (parts, across) in [(17 + level, 6.1), (23 + 2 * level, -5.3)] {
            let at = |part: usize| part as f64 / parts as f64;
            for part in 0..parts {
                let [here, next] = [at(part), at(part + 1)];
                let z = level as f64;
                triangles.push([on(here, 0.0, z), on(next, 0.0, z), on(here, across, z)]);
                triangles.push([on(next, 0.0, z), on(next, across, z), on(here, across, z)]);
            }
        }
    }
    triangles
}

#[test]
fn corners_almost_on_an_edge_make_no_more_work_than_others() {
    let triangles = ridges();
    let before = ASKED.get();
    let outline = plan_outline(&triangles);
    let each = (ASKED.get() - before) / triangles.len();
    assert!(each < 20_000, "{each} bytes a triangle");
    assert_eq!(outline.rings().len(), 1);
    // two parallelograms on the ridge
    let whole = (37.3 + 0.31 * 11.7) * (6.1 + 5.3);
    assert!(
        (outline.area() - whole).abs() < 0.01,
        "{} and {whole}",
        outline.area()
    );
}

/// Two blocks of 6 by 10 m beside each other with a gap between them, at places on no round number.
fn blocks(gap: f64) -> Vec<Triangle> {
    const AT: [f64; 2] = [-3.123_456, 7.654_321];
    let block = |x: f64| {
        let at = |dx: f64, dy: f64| [AT[0] + x + dx, AT[1] + dy, 5.0];
        let corners = [at(0.0, 0.0), at(6.0, 0.0), at(6.0, 10.0), at(0.0, 10.0)];
        [
            [corners[0], corners[1], corners[2]],
            [corners[0], corners[2], corners[3]],
        ]
    };
    [block(0.0), block(6.0 + gap)].concat()
}

#[test]
fn a_gap_of_just_over_4_cm_stays_open_and_the_bounds_stay() {
    for (gap, rings) in [(0.039, 1), (0.0401, 2), (0.041, 2)] {
        let triangles = blocks(gap);
        let outline = plan_outline(&triangles);
        assert_eq!(outline.rings().len(), rings, "a gap of {gap} m");
        let open = if rings == 2 { 0.0 } else { gap * 10.0 };
        assert!((outline.area() - 120.0 - open).abs() < 0.002, "{gap} m");
        let bounds = outline.bounds().unwrap();
        for (k, bound) in bounds.into_iter().enumerate() {
            let along = triangles.iter().flatten().map(|corner| corner[k % 2]);
            let is = if k < 2 {
                along.fold(f64::INFINITY, f64::min)
            } else {
                along.fold(f64::NEG_INFINITY, f64::max)
            };
            assert!((bound - is).abs() < 3e-5, "{bound} and {is}, {gap} m");
        }
    }
}
