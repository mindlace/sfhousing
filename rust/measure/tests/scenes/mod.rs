//! Made scenes: a box in a building's frame, its triangles and points on its walls and roof.

// each test file has this module as its own, and none uses all of it
#![allow(dead_code)]

use std::sync::Arc;

use sfh_measure::{Ground, Neighbour, Points, Site, Triangle};

/// x0, y0, z0, x1, y1, z1.
pub type Solid = [f64; 6];

pub const BOX: Solid = [-10.0, -10.0, 0.0, 10.0, 10.0, 50.0];
const STEP: f64 = 0.3;

/// The box with its walls moved out, its floor and roof where they were.
pub fn grown([x0, y0, z0, x1, y1, z1]: Solid, by: f64) -> Solid {
    [x0 - by, y0 - by, z0, x1 + by, y1 + by, z1]
}

/// The box's twelve triangles, wound outward.
pub fn triangles([x0, y0, z0, x1, y1, z1]: Solid) -> Vec<Triangle> {
    let [a, b, c, d] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    let at = |[x, y]: [f64; 2], z: f64| [x, y, z];
    let mut out = vec![
        [at(a, z0), at(c, z0), at(b, z0)],
        [at(a, z0), at(d, z0), at(c, z0)],
        [at(a, z1), at(b, z1), at(c, z1)],
        [at(a, z1), at(c, z1), at(d, z1)],
    ];
    for (p, q) in [(a, b), (b, c), (c, d), (d, a)] {
        out.push([at(p, z0), at(q, z0), at(q, z1)]);
        out.push([at(p, z0), at(q, z1), at(p, z1)]);
    }
    out
}

/// From `from`, every `STEP` metres, to just before `to`.
fn steps(from: f64, to: f64) -> Vec<f64> {
    let count = ((to - from) / STEP).ceil() as usize;
    (0..count).map(|i| from + i as f64 * STEP).collect()
}

/// Points on the box's four walls and its roof, every `STEP` metres.
pub fn points_on([x0, y0, z0, x1, y1, z1]: Solid) -> Vec<[f64; 3]> {
    let (xs, ys) = (steps(x0, x1 + 1e-6), steps(y0, y1 + 1e-6));
    let zs = steps(z0, z1);
    let mut out = Vec::new();
    let mut put = |x: f64, y: f64, z: f64| out.push([x, y, z]);
    for x in &xs {
        for y in &ys {
            put(*x, *y, z1);
        }
    }
    for z in &zs {
        for x in &xs {
            put(*x, y0, *z);
            put(*x, y1, *z);
        }
        for y in &ys {
            put(x0, *y, *z);
            put(x1, *y, *z);
        }
    }
    out
}

/// The points and `count` lone ones, each metres from everything.
pub fn with_strays(points: &[[f64; 3]], count: usize) -> Vec<[f64; 3]> {
    let lone = (0..count).map(|k| [15.0 + 3.0 * k as f64, 15.0, 5.0 * k as f64]);
    points.iter().copied().chain(lone).collect()
}

/// The ground from (x0, y0) to (x1, y1).
pub fn ground([x0, y0, x1, y1]: [f64; 4]) -> Ground {
    Ground::from_rings(&[vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]]])
}

/// A building on the box's plan, and what stands beside it.
pub fn site(neighbours: &[[f64; 4]]) -> Site {
    Site {
        bid: "made".to_owned(),
        footprint: ground([BOX[0], BOX[1], BOX[3], BOX[4]]),
        neighbours: neighbours
            .iter()
            .map(|bounds| Neighbour {
                bid: "beside".to_owned(),
                ground: ground(*bounds),
                top_m: 50.0,
            })
            .collect(),
        lots: Ground::from_rings(&[]),
    }
}

/// The points as the survey gives them, none of them noise.
pub fn surveyed(xyz: Vec<[f64; 3]>) -> Arc<Points> {
    let noise = vec![false; xyz.len()];
    Arc::new(Points { xyz, noise })
}

/// Numbers from 0 up to 1 as if by chance, the same every time.
pub fn uniform() -> impl FnMut() -> f64 {
    let mut state = 7u64;
    move || {
        // splitmix64
        state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((z ^ (z >> 31)) >> 11) as f64 / (1u64 << 53) as f64
    }
}

/// The points moved along each axis by as much as a normal spread of `by` metres gives.
pub fn shaken(points: &[[f64; 3]], by: f64) -> Vec<[f64; 3]> {
    let mut chance = uniform();
    // Box and Muller
    let mut normal = || {
        let away = (-2.0 * (1.0 - chance()).ln()).sqrt();
        away * (std::f64::consts::TAU * chance()).cos()
    };
    points
        .iter()
        .map(|at| at.map(|along| along + by * normal()))
        .collect()
}

/// The faces between one plan and the next, four each, by their corners.
pub fn faces_of(plans: &[([f64; 4], f64)]) -> Vec<[[f64; 3]; 4]> {
    let corners = |([x0, y0, x1, y1], z): ([f64; 4], f64)| {
        [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]]
    };
    let between = |two: &[([f64; 4], f64)]| {
        let (low, high) = (corners(two[0]), corners(two[1]));
        [0, 1, 2, 3].map(|k| {
            let next = (k + 1) % 4;
            [low[k], low[next], high[next], high[k]]
        })
    };
    plans.windows(2).flat_map(between).collect()
}

pub fn triangles_of(faces: &[[[f64; 3]; 4]]) -> Vec<Triangle> {
    let halves = |[a, b, c, d]: &[[f64; 3]; 4]| [[*a, *b, *c], [*a, *c, *d]];
    faces.iter().flat_map(halves).collect()
}

/// Points on the faces, closer on the flat ones: a beam from above meets more of a floor than of a
/// wall.
pub fn points_on_faces(faces: &[[[f64; 3]; 4]]) -> Vec<[f64; 3]> {
    let mix = |a: [f64; 3], b: [f64; 3], by: f64| [0, 1, 2].map(|k| a[k] + by * (b[k] - a[k]));
    let away = |a: [f64; 3], b: [f64; 3]| {
        let square = |k: usize| (a[k] - b[k]).powi(2);
        (square(0) + square(1) + square(2)).sqrt()
    };
    let mut points = Vec::new();
    for [a, b, c, d] in faces.iter().copied() {
        let step = if a[2] == d[2] { 0.1 } else { 0.3 };
        let count = |far: f64| (far / step).ceil() as usize;
        let (across, along) = (count(away(a, d)), count(away(a, b).max(away(c, d))));
        for i in 0..=across {
            let up = i as f64 / across as f64;
            let (from, to) = (mix(a, d, up), mix(b, c, up));
            points.extend((0..=along).map(|k| mix(from, to, k as f64 / along as f64)));
        }
    }
    points
}
