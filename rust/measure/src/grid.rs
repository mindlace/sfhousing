//! A building's points on a grid of 0.25 m cells: the height of each cell, the ground that is the
//! building's, and masks of cells grown, shrunk and drawn round.

use crate::{Ground, outline};

pub const CELL_M: f64 = 0.25;
pub const GRID_MARGIN_M: f64 = 4.0;
/// A cell with no point takes the height of one this near.
pub const HOLE_M: f64 = 1.0;
/// The height of a cell with no point near.
pub const EMPTY: f64 = -1.0;

/// Cells that are in or out, row by row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mask {
    pub rows: usize,
    pub columns: usize,
    pub cells: Vec<bool>,
}

/// For each row from the disk's lowest to its highest, how many cells it reaches to either side.
fn disk(radius_m: f64) -> Vec<usize> {
    let radius = (radius_m / CELL_M).round_ties_even() as i64;
    let reach = |row: i64| {
        let within = |column: &i64| column * column + row * row <= radius * radius;
        (0..=radius).rev().find(within).unwrap_or(0) as usize
    };
    (-radius..=radius).map(reach).collect()
}

/// A cell and the four beside it.
const CROSS: [usize; 3] = [0, 1, 0];

impl Mask {
    /// Spikes narrower than twice the radius dropped.
    pub fn opened(&self, radius_m: f64) -> Mask {
        let disk = disk(radius_m);
        self.eroded(&disk, false).dilated(&disk)
    }

    /// Gaps narrower than twice the radius filled, with nothing beyond the grid's edge.
    pub fn closed(&self, radius_m: f64) -> Mask {
        let disk = disk(radius_m);
        let margin = disk.len() / 2;
        self.padded(margin)
            .dilated(&disk)
            .eroded(&disk, false)
            .inner(margin)
    }

    /// The cells and those at most this far from them.
    pub fn widened(&self, radius_m: f64) -> Mask {
        self.dilated(&disk(radius_m))
    }

    /// The cells and those at most so many steps from them, a step being to one of the four beside.
    pub fn grown(&self, cells: usize) -> Mask {
        (0..cells).fold(self.clone(), |mask, _| mask.dilated(&CROSS))
    }

    /// The cells that are more than so many steps from one that is out; beyond the grid all are.
    pub fn shrunk(&self, cells: usize) -> Mask {
        (0..cells).fold(self.clone(), |mask, _| mask.eroded(&CROSS, false))
    }

    /// The cells that hang together by their sides, as (row, column): a patch by its first cell,
    /// and each patch's cells too, in the order of the grid.
    pub fn patches(&self) -> Vec<Vec<(usize, usize)>> {
        let mut left = self.cells.clone();
        let mut patches = Vec::new();
        for first in 0..left.len() {
            if !std::mem::take(&mut left[first]) {
                continue;
            }
            let mut patch = vec![first];
            let mut looked = 0;
            while let Some(cell) = patch.get(looked).copied() {
                looked += 1;
                let (row, column) = (cell / self.columns, cell % self.columns);
                let beside = [
                    (row > 0).then(|| cell - self.columns),
                    (column > 0).then(|| cell - 1),
                    (column + 1 < self.columns).then(|| cell + 1),
                    (row + 1 < self.rows).then(|| cell + self.columns),
                ];
                for next in beside.into_iter().flatten() {
                    if std::mem::take(&mut left[next]) {
                        patch.push(next);
                    }
                }
            }
            patch.sort_unstable();
            let place = |cell: usize| (cell / self.columns, cell % self.columns);
            patches.push(patch.into_iter().map(place).collect());
        }
        patches
    }

    /// For every side between a cell that is in and one that is out, the place in `cells` of the one
    /// that is out.
    pub(crate) fn beyond_edges(&self) -> impl Iterator<Item = usize> {
        let (rows, columns) = (self.rows, self.columns);
        let cells = (0..self.cells.len()).filter(|cell| self.cells[*cell]);
        let sides = cells.flat_map(move |cell| {
            let (row, column) = (cell / columns, cell % columns);
            let beside = [
                (row > 0).then(|| cell - columns),
                (column > 0).then(|| cell - 1),
                (column + 1 < columns).then(|| cell + 1),
                (row + 1 < rows).then(|| cell + columns),
            ];
            beside.into_iter().flatten()
        });
        sides.filter(|beside| !self.cells[*beside])
    }

    /// How many cells are in.
    pub fn count(&self) -> usize {
        self.cells.iter().filter(|cell| **cell).count()
    }

    /// Its cells that the other lacks.
    pub fn without(&self, other: &Mask) -> Mask {
        let pairs = self.cells.iter().zip(&other.cells);
        Mask {
            cells: pairs.map(|(own, other)| *own && !*other).collect(),
            ..*self
        }
    }

    /// The cells that are in both.
    pub fn and(&self, other: &Mask) -> Mask {
        let pairs = self.cells.iter().zip(&other.cells);
        Mask {
            cells: pairs.map(|(a, b)| *a && *b).collect(),
            ..*self
        }
    }

    /// The cells with one that is in under the shape centred on them. The shapes are the same
    /// turned half round, so this is also each cell's shape laid down.
    fn dilated(&self, shape: &[usize]) -> Mask {
        let out = Mask {
            cells: self.cells.iter().map(|cell| !cell).collect(),
            ..*self
        };
        let mut mask = out.eroded(shape, true);
        for cell in &mut mask.cells {
            *cell = !*cell;
        }
        mask
    }

    /// The cells whose whole shape is in; `beyond` says what the cells past the grid's edge are.
    fn eroded(&self, shape: &[usize], beyond: bool) -> Mask {
        let (rows, columns) = (self.rows, self.columns);
        let middle = shape.len() / 2;
        let mut cells = vec![true; self.cells.len()];
        // per cell of a row, how many cells in a row are in up to it, itself among them
        let mut run = vec![0; columns];
        for (row, line) in self.cells.chunks_exact(columns.max(1)).enumerate() {
            let mut length = if beyond { columns + middle } else { 0 };
            for (at, cell) in run.iter_mut().zip(line) {
                length = if *cell { length + 1 } else { 0 };
                *at = length;
            }
            for (k, reach) in shape.iter().enumerate() {
                // the row of the cells this line lies `k - middle` rows above
                let Some(target) = (row + middle).checked_sub(k).filter(|at| *at < rows) else {
                    continue;
                };
                let target = &mut cells[target * columns..][..columns];
                for (column, cell) in target.iter_mut().enumerate() {
                    let last = column + reach;
                    let length = match run.get(last) {
                        Some(length) => *length,
                        // the shape ends past the edge
                        None if beyond => run[columns - 1] + (last + 1 - columns),
                        None => 0,
                    };
                    *cell &= length > 2 * reach;
                }
            }
        }
        if !beyond {
            let whole = |row: usize| row >= middle && row + middle < rows;
            for (row, line) in cells.chunks_exact_mut(columns.max(1)).enumerate() {
                if !whole(row) {
                    line.fill(false);
                }
            }
        }
        Mask {
            rows,
            columns,
            cells,
        }
    }

    /// The mask with so many cells that are out on every side.
    pub(crate) fn padded(&self, by: usize) -> Mask {
        let columns = self.columns + 2 * by;
        let rows = self.rows + 2 * by;
        let mut cells = vec![false; rows * columns];
        for (row, line) in self.cells.chunks_exact(self.columns.max(1)).enumerate() {
            cells[(row + by) * columns + by..][..self.columns].copy_from_slice(line);
        }
        Mask {
            rows,
            columns,
            cells,
        }
    }

    /// The mask without so many cells on every side.
    fn inner(&self, by: usize) -> Mask {
        let (rows, columns) = (self.rows - 2 * by, self.columns - 2 * by);
        let line = |row: usize| &self.cells[(row + by) * self.columns + by..][..columns];
        Mask {
            rows,
            columns,
            cells: (0..rows).flat_map(line).copied().collect(),
        }
    }
}

/// Cells over some bounds and a margin about them; row 0 is the least y.
#[derive(Debug, Clone, PartialEq)]
pub struct Grid {
    pub x0: f64,
    pub y0: f64,
    pub rows: usize,
    pub columns: usize,
}

impl Grid {
    /// The bounds are x0, y0, x1, y1.
    pub fn over([x0, y0, x1, y1]: [f64; 4]) -> Grid {
        let count = |from: f64, to: f64| ((to - from + 2.0 * GRID_MARGIN_M) / CELL_M) as usize + 1;
        Grid {
            x0: x0 - GRID_MARGIN_M,
            y0: y0 - GRID_MARGIN_M,
            rows: count(y0, y1),
            columns: count(x0, x1),
        }
    }

    /// The place's row and column, the nearest cell for one off the grid.
    pub fn cell(&self, at: [f64; 2]) -> (usize, usize) {
        // a number under 0 becomes 0
        let column = ((at[0] - self.x0) / CELL_M) as usize;
        let row = ((at[1] - self.y0) / CELL_M) as usize;
        (row.min(self.rows - 1), column.min(self.columns - 1))
    }

    /// Where the place's cell stands in a list of all of them, row by row.
    pub fn index(&self, at: [f64; 2]) -> usize {
        let (row, column) = self.cell(at);
        row * self.columns + column
    }

    /// Whether the place is on the grid.
    pub fn holds(&self, [x, y]: [f64; 2]) -> bool {
        let x1 = self.x0 + self.columns as f64 * CELL_M;
        let y1 = self.y0 + self.rows as f64 * CELL_M;
        x > self.x0 && x < x1 && y > self.y0 && y < y1
    }

    /// The cells whose centres lie on the ground.
    pub fn inside(&self, ground: &Ground) -> Mask {
        let rings = ground.rings();
        let edges = rings.iter().flat_map(|ring| ring.array_windows::<2>());
        // read even-odd: a hole's ring turns the count even again, whichever way it is wound
        self.wound(edges.copied(), |turns| turns % 2 != 0)
    }

    /// The cells the ground's edge runs through, and some about them. All of any other cell is on the
    /// ground or off it.
    pub(crate) fn by_edge(&self, ground: &Ground) -> Mask {
        let mut cells = vec![false; self.rows * self.columns];
        for ring in ground.rings() {
            for [a, b] in ring.array_windows::<2>() {
                let along = [b[0] - a[0], b[1] - a[1]];
                let steps = (along[0].hypot(along[1]) / CELL_M).ceil();
                for k in 0..=steps as usize {
                    let share = k as f64 / steps.max(1.0);
                    let at = [a[0] + share * along[0], a[1] + share * along[1]];
                    if self.holds(at) {
                        cells[self.index(at)] = true;
                    }
                }
            }
        }
        let mask = Mask {
            rows: self.rows,
            columns: self.columns,
            cells,
        };
        // two steps a cell long at most apart, so the cells between them are beside one of them
        mask.grown(2)
    }

    /// The highest point in each cell, row by row; a cell with none takes the height of the nearest
    /// one within `HOLE_M`, and is `EMPTY` where there is none.
    pub fn heights(&self, points: &[[f64; 3]]) -> Vec<f64> {
        self.heights_of(points.iter().copied())
    }

    pub(crate) fn heights_of(&self, points: impl Iterator<Item = [f64; 3]>) -> Vec<f64> {
        let top = self.tops_of(points);
        let about = near_first(HOLE_M);
        let full = |z: &f64| z.is_finite();
        let height = |cell: usize| {
            if full(&top[cell]) {
                return top[cell];
            }
            let (row, column) = (cell / self.columns, cell % self.columns);
            let nearest = about.iter().find_map(|(up, along)| {
                let row = row.checked_add_signed(*up).filter(|at| *at < self.rows)?;
                let column = column
                    .checked_add_signed(*along)
                    .filter(|at| *at < self.columns)?;
                top.get(row * self.columns + column).filter(|z| full(z))
            });
            nearest.copied().unwrap_or(EMPTY)
        };
        (0..top.len()).map(height).collect()
    }

    /// The highest point in each cell, row by row; minus infinity in one with none.
    pub(crate) fn tops_of(&self, points: impl Iterator<Item = [f64; 3]>) -> Vec<f64> {
        let mut top = vec![f64::NEG_INFINITY; self.rows * self.columns];
        for [x, y, z] in points {
            let cell = &mut top[self.index([x, y])];
            *cell = cell.max(z);
        }
        top
    }

    /// The mask's ground, its edges half way between the centres of cells in and out, then
    /// simplified (Douglas and Peucker). Two cells that touch only at a corner are apart. The
    /// corners left are the Python's, and the rings are in its order and start where its do.
    pub fn outline(&self, mask: &Mask, tolerance_m: f64) -> Ground {
        let half = CELL_M / 2.0;
        let polygons = outline::outline(mask, tolerance_m / half);
        let place = |[x, y]: [f64; 2]| [self.x0 + (x + 1.0) * half, self.y0 + (y + 1.0) * half];
        let ring = |ring: Vec<[f64; 2]>| ring.into_iter().map(place).collect();
        Ground::from_polygons(
            polygons
                .into_iter()
                .map(|rings| rings.into_iter().map(ring).collect()),
        )
    }

    /// The cells for whose centres `is_in` holds of the turns the edges make round them,
    /// anticlockwise ones less clockwise ones. The edges have to close.
    pub(crate) fn wound(
        &self,
        edges: impl Iterator<Item = [[f64; 2]; 2]>,
        is_in: impl Fn(i32) -> bool,
    ) -> Mask {
        let columns = self.columns;
        // where an edge crosses a row of centres, the turns change for the centres from there on
        let mut turns = vec![0i32; self.rows * columns];
        let place = |[x, y]: [f64; 2]| [(x - self.x0) / CELL_M - 0.5, (y - self.y0) / CELL_M - 0.5];
        for edge in edges {
            let [[ax, ay], [bx, by]] = edge.map(place);
            let first = ay.min(by).ceil().clamp(0.0, self.rows as f64) as usize;
            let last = ay.max(by).ceil().clamp(0.0, self.rows as f64) as usize;
            let turn = if by > ay { -1 } else { 1 };
            for row in first..last {
                let share = (row as f64 - ay) / (by - ay);
                let column = (ax + share * (bx - ax)).ceil().max(0.0) as usize;
                if column < columns {
                    turns[row * columns + column] += turn;
                }
            }
        }
        for line in turns.chunks_exact_mut(columns) {
            let mut sum = 0;
            for turn in line {
                sum += *turn;
                *turn = sum;
            }
        }
        Mask {
            rows: self.rows,
            columns,
            cells: turns.into_iter().map(is_in).collect(),
        }
    }
}

/// The steps up and along to the cells at most so far away, the nearest first. Of two as near the
/// one further left comes first, then the lower: scipy's `distance_transform_edt` chooses so, and
/// another choice makes buildings larger on the whole.
fn near_first(within_m: f64) -> Vec<(isize, isize)> {
    let most = (within_m / CELL_M) as isize;
    let away = |(up, along): &(isize, isize)| up * up + along * along;
    let mut steps: Vec<(isize, isize)> = (-most..=most)
        .flat_map(|up| (-most..=most).map(move |along| (up, along)))
        .filter(|step| away(step) as f64 * CELL_M * CELL_M <= within_m * within_m)
        .collect();
    steps.sort_by_key(|(up, along)| (away(&(*up, *along)), *along, *up));
    steps
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A mask drawn with # for the cells that are in, the first line row 0.
    fn drawn(lines: &[&str]) -> Mask {
        Mask {
            rows: lines.len(),
            columns: lines[0].len(),
            cells: lines.concat().chars().map(|cell| cell == '#').collect(),
        }
    }

    fn lines(mask: &Mask) -> Vec<String> {
        let line = |cells: &[bool]| cells.iter().map(|c| if *c { '#' } else { '.' }).collect();
        mask.cells.chunks(mask.columns).map(line).collect()
    }

    /// Cells in and out as if by chance, the same every time.
    fn scattered(rows: usize, columns: usize, share: u32) -> Mask {
        let mut state = 12345u32;
        let mut next = || {
            state = state.wrapping_mul(1_103_515_245).wrapping_add(12345);
            (state >> 16) % 100 < share
        };
        Mask {
            rows,
            columns,
            cells: (0..rows * columns).map(|_| next()).collect(),
        }
    }

    /// Whether every (or any) cell of the disk about each cell is in, by looking at each.
    fn slowly(mask: &Mask, radius: i64, every: bool) -> Mask {
        let (rows, columns) = (mask.rows as i64, mask.columns as i64);
        let is_in = |row: i64, column: i64| {
            (0..rows).contains(&row)
                && (0..columns).contains(&column)
                && mask.cells[(row * columns + column) as usize]
        };
        let about = |cell: i64| {
            let (row, column) = (cell / columns, cell % columns);
            let mut under = (-radius..=radius)
                .flat_map(|up| (-radius..=radius).map(move |along| (up, along)))
                .filter(|(up, along)| {
                    (up * up + along * along) as f64 <= (radius * radius) as f64 + 0.5
                })
                .map(|(up, along)| is_in(row + up, column + along));
            if every {
                under.all(|cell| cell)
            } else {
                under.any(|cell| cell)
            }
        };
        Mask {
            cells: (0..rows * columns).map(about).collect(),
            ..*mask
        }
    }

    #[test]
    fn opening_and_closing_are_a_disk_laid_on_every_cell() {
        for (rows, columns, share) in [(40, 31, 96), (31, 40, 30), (5, 3, 90), (1, 1, 100)] {
            let mask = scattered(rows, columns, share);
            for (radius_m, radius) in [(0.25, 1), (0.75, 3), (1.0, 4)] {
                let opened = slowly(&slowly(&mask, radius, true), radius, false);
                assert_eq!(lines(&mask.opened(radius_m)), lines(&opened));
                let wide = mask.padded(2 * radius as usize);
                let closed = slowly(&slowly(&wide, radius, false), radius, true);
                let closed = closed.inner(2 * radius as usize);
                assert_eq!(lines(&mask.closed(radius_m)), lines(&closed));
            }
        }
    }

    #[test]
    fn a_mask_grows_and_shrinks_by_steps_to_the_sides() {
        let one = drawn(&[".....", ".....", "..#..", ".....", "....."]);
        let grown = one.grown(2);
        assert_eq!(lines(&grown), ["..#..", ".###.", "#####", ".###.", "..#.."]);
        assert_eq!(grown.shrunk(2).count(), 1);
        assert_eq!(one.grown(0), one);
        // past the grid's edge nothing is in
        let full = drawn(&["###", "###", "###"]);
        assert_eq!(lines(&full.shrunk(1)), ["...", ".#.", "..."]);
    }

    #[test]
    fn patches_hang_together_by_their_sides() {
        let mask = drawn(&["##..#", ".#.#.", "...##"]);
        let patches = mask.patches();
        assert_eq!(
            patches,
            [
                vec![(0, 0), (0, 1), (1, 1)],
                vec![(0, 4)],
                vec![(1, 3), (2, 3), (2, 4)]
            ]
        );
    }

    #[test]
    fn a_place_off_the_grid_has_the_nearest_cell() {
        let grid = Grid::over([0.0, 0.0, 1.0, 2.0]);
        assert_eq!((grid.x0, grid.y0), (-4.0, -4.0));
        assert_eq!((grid.rows, grid.columns), (41, 37));
        assert_eq!(grid.cell([0.0, 0.3]), (17, 16));
        assert_eq!(grid.cell([-99.0, 99.0]), (40, 0));
        assert!(grid.holds([0.0, 0.0]));
        assert!(!grid.holds([-4.0, 0.0]) && !grid.holds([0.0, 6.25]));
    }

    #[test]
    fn a_hole_takes_the_height_of_the_nearest_within_a_metre() {
        let grid = Grid::over([0.0, 0.0, 1.0, 1.0]);
        let heights = grid.heights(&[[0.1, 0.1, 5.0], [0.1, 0.1, 3.0], [0.6, 0.1, 8.0]]);
        let at = |x: f64, y: f64| heights[grid.index([x, y])];
        assert_eq!((at(0.1, 0.1), at(0.6, 0.1)), (5.0, 8.0));
        assert_eq!((at(-0.4, 0.1), at(1.1, 0.1)), (5.0, 8.0));
        // four cells away is a metre, and five is over it
        assert_eq!((at(0.1, 1.1), at(0.1, 1.3)), (5.0, EMPTY));
        assert_eq!(at(-0.9, -0.1), EMPTY);
        assert!(grid.heights(&[]).iter().all(|z| *z == EMPTY));
    }

    #[test]
    fn of_two_as_near_a_hole_takes_the_one_scipy_takes() {
        // a full cell a step to each side of an empty one, and which of them is taken
        let taken = |steps: &[(f64, f64, f64)]| {
            let grid = Grid::over([0.0, 0.0, 1.0, 1.0]);
            let points = steps
                .iter()
                .map(|(x, y, z)| [0.1 + 0.25 * x, 0.1 + 0.25 * y, *z]);
            grid.heights(&points.collect::<Vec<_>>())[grid.index([0.1, 0.1])]
        };
        let (left, right) = ((-1.0, 0.0, 1.0), (1.0, 0.0, 2.0));
        let (below, above) = ((0.0, -1.0, 3.0), (0.0, 1.0, 4.0));
        assert_eq!(taken(&[above, below, right, left]), 1.0);
        assert_eq!(taken(&[above, below, right]), 3.0);
        assert_eq!(taken(&[above, right]), 4.0);
        assert_eq!(taken(&[(-1.0, 1.0, 5.0), (1.0, -1.0, 6.0)]), 5.0);
        // the nearer first, wherever it is
        assert_eq!(taken(&[(-1.0, -1.0, 5.0), right]), 2.0);
    }

    #[test]
    fn the_ground_of_a_grid_leaves_its_holes_out() {
        let square = |x0: f64, side: f64| {
            vec![
                [x0, x0],
                [x0 + side, x0],
                [x0 + side, x0 + side],
                [x0, x0 + side],
            ]
        };
        let ground = Ground::from_rings(&[square(0.0, 10.0), square(3.0, 4.0)]);
        let grid = Grid::over(ground.bounds().unwrap());
        let mask = grid.inside(&ground);
        assert_eq!(mask.count(), (40 * 40 - 16 * 16));
        assert!(!mask.cells[grid.index([5.0, 5.0])] && mask.cells[grid.index([1.0, 1.0])]);
        assert_eq!(grid.inside(&Ground::from_rings(&[])).count(), 0);
    }

    #[test]
    fn an_outline_runs_half_way_between_the_cells() {
        let grid = Grid {
            x0: 100.0,
            y0: 200.0,
            rows: 5,
            columns: 7,
        };
        let mask = drawn(&["###....", "#.#..#.", "###.#..", ".......", "......#"]);
        // before simplifying, a ring cuts each corner by half a cell
        let whole = grid.outline(&mask, 0.0);
        let cells = CELL_M * CELL_M;
        assert!((whole.area() - (9.0 - 0.5 - 0.5 + 3.0 * 0.5) * cells).abs() < 1e-6);
        assert!(whole.contains([100.125, 200.125]) && !whole.contains([100.375, 200.375]));
        // two cells that touch at a corner are apart
        assert_eq!(whole.rings().len(), 5);
        let bounds = whole.bounds().unwrap();
        for (found, side) in bounds.iter().zip([100.0, 200.0, 101.75, 201.25]) {
            assert!((found - side).abs() < 1e-6, "{bounds:?}");
        }

        let grid = Grid {
            rows: 40,
            columns: 60,
            ..grid
        };
        let block = Mask {
            rows: 40,
            columns: 60,
            cells: vec![true; 2400],
        };
        let simple = grid.outline(&block, 0.35);
        // four corners, the place it starts at, and that place again
        assert!(simple.rings()[0].len() <= 6, "{:?}", simple.rings());
        // the Python's is 147.2: a cut corner stays where the ring starts
        assert!((simple.area() - 147.2).abs() < 0.5);
    }
}
