//! A model's mesh on the grid: its section at a height, its tops and its plan.

use std::fmt;

use crate::{CELL_M, Grid, Ground, Mask};

/// Three corners in the building's frame, wound outward.
pub type Triangle = [[f64; 3]; 3];

/// No corner of a mesh is further than this from the frame's origin along any axis. Past it the
/// digits of a product of three lengths begin to go, and a shape measures as another.
pub const MESH_REACH_M: f64 = 1e6;

/// Why bytes are no mesh.
#[derive(Debug, Clone, PartialEq)]
pub enum MeshFault {
    /// The bytes are no whole number of triangles.
    Size(usize),
    /// A corner of the triangle, counted from 0, is no number or past `MESH_REACH_M`.
    Corner { triangle: usize, at: [f64; 3] },
}

impl fmt::Display for MeshFault {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            MeshFault::Size(bytes) => write!(
                f,
                "a mesh of {bytes} bytes, and a triangle has {TRIANGLE_BYTES}"
            ),
            MeshFault::Corner { triangle, at } => write!(
                f,
                "triangle {triangle} has a corner at {at:?}, over {} km off or no number",
                MESH_REACH_M / 1000.0
            ),
        }
    }
}

impl std::error::Error for MeshFault {}

const TRIANGLE_BYTES: usize = 72;

/// A mesh as the pipeline writes one: little-endian f64, nine a triangle. Every mesh from outside
/// comes in here: what is measured takes its corners as they are.
pub fn read_mesh(bytes: &[u8]) -> Result<Vec<Triangle>, MeshFault> {
    let (triangles, rest) = bytes.as_chunks::<TRIANGLE_BYTES>();
    if !rest.is_empty() {
        return Err(MeshFault::Size(bytes.len()));
    }
    let read = |(triangle, bytes): (usize, &[u8; TRIANGLE_BYTES])| {
        let (numbers, _) = bytes.as_chunks::<8>();
        let corners: Triangle =
            [0, 3, 6].map(|k| [0, 1, 2].map(|axis| f64::from_le_bytes(numbers[k + axis])));
        // false of what is no number, too
        let is_near = |at: &[f64; 3]| at.iter().all(|along| along.abs() <= MESH_REACH_M);
        match corners.iter().find(|at| !is_near(at)) {
            Some(at) => Err(MeshFault::Corner { triangle, at: *at }),
            None => Ok(corners),
        }
    };
    triangles.iter().enumerate().map(read).collect()
}

/// The part of the triangles over the ground from (x0, y0) to (x1, y1): the far part of a model would
/// make a cloud's grid larger than the memory there is.
pub fn cut_to(triangles: &[Triangle], [x0, y0, x1, y1]: [f64; 4]) -> Vec<Triangle> {
    // each side as the axis across it, where it stands, and the way that is within
    let sides = [(0, x0, 1.0), (1, y0, 1.0), (0, x1, -1.0), (1, y1, -1.0)];
    let mut kept = Vec::with_capacity(triangles.len());
    for triangle in triangles {
        let mut corners = triangle.to_vec();
        for (axis, at, way) in sides {
            corners = within_side(&corners, axis, at, way);
        }
        let fan = (2..corners.len()).map(|k| [corners[0], corners[k - 1], corners[k]]);
        kept.extend(fan);
    }
    kept
}

/// A convex outline's part on one side of an upright plane (Sutherland and Hodgman).
fn within_side(corners: &[[f64; 3]], axis: usize, at: f64, way: f64) -> Vec<[f64; 3]> {
    let depth = |corner: &[f64; 3]| (corner[axis] - at) * way;
    let mut kept = Vec::with_capacity(corners.len() + 1);
    for (k, b) in corners.iter().enumerate() {
        let a = &corners[(k + corners.len() - 1) % corners.len()];
        let (from, to) = (depth(a), depth(b));
        if (from < 0.0) != (to < 0.0) {
            let share = from / (from - to);
            let mut crossing = [0, 1, 2].map(|k| a[k] + share * (b[k] - a[k]));
            crossing[axis] = at;
            kept.push(crossing);
        }
        if to >= 0.0 {
            kept.push(*b);
        }
    }
    kept
}

/// Keeps a cut off the levels a shape is drawn at.
pub const SECTION_NUDGE_M: f64 = 0.00137;

/// The triangles' cut at height z, the solid on the left of each segment.
pub fn section(triangles: &[Triangle], z: f64) -> Vec<[[f64; 2]; 2]> {
    let z = z + SECTION_NUDGE_M;
    triangles
        .iter()
        .filter_map(|corners| {
            let above = corners.map(|corner| corner[2] > z);
            let count = above.iter().filter(|is| **is).count();
            if count != 1 && count != 2 {
                return None;
            }
            // the corner alone on its side of the cut, and the two edges that leave it
            let alone = above.iter().position(|is| *is == (count == 1))?;
            let [a, b, c] = [0, 1, 2].map(|k| corners[(alone + k) % 3]);
            let crossing = |p: [f64; 3], q: [f64; 3]| {
                let share = (z - p[2]) / (q[2] - p[2]);
                [p[0] + share * (q[0] - p[0]), p[1] + share * (q[1] - p[1])]
            };
            Some(if count == 1 {
                [crossing(a, b), crossing(a, c)]
            } else {
                [crossing(a, c), crossing(a, b)]
            })
        })
        .collect()
}

/// The cells inside the model at height z, by the winding along each row.
pub fn section_mask(grid: &Grid, triangles: &[Triangle], z: f64) -> Mask {
    grid.wound(section(triangles, z).into_iter(), |turns| turns != 0)
}

/// The top of the model over each cell, row by row; 0 where there is none.
pub fn height_map(grid: &Grid, triangles: &[Triangle]) -> Vec<f64> {
    let mut top = vec![0.0f64; grid.rows * grid.columns];
    for corners in triangles {
        let [a, b, c] = corners.map(|corner| {
            [
                (corner[0] - grid.x0) / CELL_M - 0.5,
                (corner[1] - grid.y0) / CELL_M - 0.5,
            ]
        });
        let whole = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
        // twice the ground under it, in square metres: an upright one has no top
        if (whole * CELL_M * CELL_M).abs() <= 1e-9 {
            continue;
        }
        let rows = centres(a[1], b[1], c[1], grid.rows);
        let columns = centres(a[0], b[0], c[0], grid.columns);
        for row in rows {
            for column in columns.clone() {
                let (x, y) = (column as f64 - c[0], row as f64 - c[1]);
                // the weights of the three corners there
                let of_a = ((b[1] - c[1]) * x + (c[0] - b[0]) * y) / whole;
                let of_b = ((c[1] - a[1]) * x + (a[0] - c[0]) * y) / whole;
                let of_c = 1.0 - of_a - of_b;
                if of_a >= -1e-6 && of_b >= -1e-6 && of_c >= -1e-6 {
                    let height = of_a * corners[0][2] + of_b * corners[1][2] + of_c * corners[2][2];
                    let here = &mut top[row * grid.columns + column];
                    *here = here.max(height);
                }
            }
        }
    }
    top
}

/// The cells of `count` whose centres lie between the least and the most of three places.
fn centres(a: f64, b: f64, c: f64, count: usize) -> std::ops::Range<usize> {
    let first = a.min(b).min(c).ceil().max(0.0) as usize;
    let last = a.max(b).max(c).floor();
    let end = if last < 0.0 { 0 } else { last as usize + 1 };
    first..end.min(count)
}

/// The model's whole plan, every height together.
pub fn plan_outline(triangles: &[Triangle]) -> Ground {
    let plans: Vec<[[f64; 2]; 3]> = triangles
        .iter()
        .map(|corners| corners.map(|[x, y, _]| [x, y]))
        .collect();
    shadow(&plans)
}

/// The ground under triangles given by two of their coordinates, gaps under 4 cm closed. A square
/// hole of up to 5 cm goes too: of its width 4 cm are closed, and the 1 cm by 1 cm that is left is
/// under the least ring of `Ground::tidy`.
pub(crate) fn shadow(corners: &[[[f64; 2]; 3]]) -> Ground {
    let with_size: Vec<[[f64; 2]; 3]> = corners
        .iter()
        .filter(|[a, b, c]| {
            let twice = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
            twice.abs() > 1e-3
        })
        .copied()
        .collect();
    Ground::under(&with_size).closed(0.02)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mesh_is_cut_at_the_sides_and_keeps_its_way_round() {
        // a square of two triangles, 10 m on a side, that rises 1 m a metre along x
        let square = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        let at = |k: usize| [square[k][0], square[k][1], square[k][0]];
        let mesh = [[at(0), at(1), at(2)], [at(0), at(2), at(3)]];
        let twice =
            |[a, b, c]: &Triangle| (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        let area = |mesh: &[Triangle]| mesh.iter().map(twice).sum::<f64>() / 2.0;
        let cut = cut_to(&mesh, [2.0, -5.0, 6.0, 7.0]);
        assert!((area(&cut) - 28.0).abs() < 1e-9);
        assert!(cut.iter().all(|triangle| twice(triangle) >= 0.0));
        for corner in cut.iter().flatten() {
            assert!((2.0..=6.0).contains(&corner[0]) && (0.0..=7.0).contains(&corner[1]));
            assert!((corner[2] - corner[0]).abs() < 1e-9);
        }
        // one within is as it was, and one outside is gone
        assert_eq!(cut_to(&mesh, [-1.0, -1.0, 11.0, 11.0]), mesh);
        assert!(cut_to(&mesh, [20.0, 0.0, 30.0, 10.0]).is_empty());
        // a corner a thousand kilometres off
        let far = [[0.0, 0.0, 0.0], [1e6, 0.0, 0.0], [0.0, 1.0, 0.0]];
        let near = cut_to(&[far], [-30.0, -30.0, 30.0, 30.0]);
        assert!(near.iter().flatten().all(|corner| corner[0] <= 30.0));
        assert!((area(&near) - 30.0).abs() < 0.01);
    }
}
