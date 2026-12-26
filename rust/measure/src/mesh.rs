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

/// The ground under triangles given by two of their coordinates, gaps under 4 cm closed.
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
