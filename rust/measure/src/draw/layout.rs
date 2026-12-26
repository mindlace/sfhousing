//! Where the parts of a sheet stand: beside or under each other, as the building's shape has them
//! the largest.

use super::canvas::Rect;

/// The room is cut at whole parts of it, across and up: 40 pixels across a sheet.
const PARTS: usize = 39;

/// Cells that are drawn alike, and how large in a room of some pixels.
pub(super) struct Part<'a> {
    /// How much its size counts against the others'.
    pub weight: f64,
    /// The cells' ways to stand in a room, from its upper left corner; an earlier one wins a tie.
    pub ways: Vec<Box<dyn Fn([i64; 2]) -> Way + 'a>>,
}

/// The cells of a part, and the pixels a metre that all of them have room for: none of too small a
/// room.
pub(super) struct Way {
    pub cells: Vec<Rect>,
    pub scale: Option<f64>,
}

/// A part's cells on the picture and its pixels a metre.
pub(super) struct Placed {
    pub cells: Vec<Rect>,
    pub scale: f64,
}

/// `count` cells of one size, in so many columns.
pub(super) fn cells(count: usize, columns: usize, [width, height]: [i64; 2]) -> Vec<Rect> {
    let rows = count.div_ceil(columns) as i64;
    let (across, up) = (width / columns as i64, height / rows);
    (0..count)
        .map(|k| {
            let (row, column) = ((k / columns) as i64, (k % columns) as i64);
            Rect::sized(column * across, row * up, across, up)
        })
        .collect()
}

/// How a set of parts stands in a room: the first of two sets and where the room is cut.
#[derive(Clone, Copy)]
struct Cut {
    first: usize,
    at: usize,
    is_across: bool,
}

/// For every set of parts (a bit each) and every room (in parts across and up), what it is worth at
/// most and the cut that has it so.
struct Table {
    worth: Vec<f64>,
    cuts: Vec<Option<Cut>>,
}

fn index(set: usize, across: usize, up: usize) -> usize {
    (set * (PARTS + 1) + across) * (PARTS + 1) + up
}

/// The parts' cells in the room, as large as they go: of all ways to cut the room in two, and each
/// half again, the one with the greatest weighted product of the scales. The first part is at the
/// upper left.
pub(super) fn arranged(parts: &[Part], room: [i64; 2]) -> Vec<Placed> {
    let pixels = |axis: usize, count: usize| room[axis] * count as i64 / PARTS as i64;
    let sets = 1 << parts.len();
    let mut table = Table {
        worth: vec![f64::NEG_INFINITY; index(sets, 0, 0)],
        cuts: vec![None; index(sets, 0, 0)],
    };
    for set in 1..sets {
        for across in 1..=PARTS {
            for up in 1..=PARTS {
                let here = index(set, across, up);
                if set.is_power_of_two() {
                    let part = &parts[set.trailing_zeros() as usize];
                    let size = [pixels(0, across), pixels(1, up)];
                    if let Some(way) = best(part, size) {
                        table.worth[here] = part.weight * way.scale.ln();
                    }
                } else {
                    let (worth, cut) = best_cut(&table.worth, set, across, up);
                    table.worth[here] = worth;
                    table.cuts[here] = cut;
                }
            }
        }
    }

    let mut placed: Vec<Option<Placed>> = parts.iter().map(|_| None).collect();
    let mut left = vec![(sets - 1, [0, 0], [PARTS, PARTS])];
    while let Some((set, from, size)) = left.pop() {
        if set.is_power_of_two() {
            let k = set.trailing_zeros() as usize;
            let [x, y] = [0, 1].map(|axis| pixels(axis, from[axis]));
            let to = [0, 1].map(|axis| pixels(axis, from[axis] + size[axis]));
            let found = best(&parts[k], [to[0] - x, to[1] - y]);
            placed[k] = found.map(|found| Placed {
                cells: found
                    .cells
                    .iter()
                    .map(|cell| Rect::sized(x + cell.x0, y + cell.y0, cell.width(), cell.height()))
                    .collect(),
                ..found
            });
            continue;
        }
        let cut = table.cuts[index(set, size[0], size[1])].expect("room for every part");
        let axis = usize::from(!cut.is_across);
        let (mut first, mut second, mut from_second) = (size, size, from);
        first[axis] = cut.at;
        second[axis] -= cut.at;
        from_second[axis] += cut.at;
        left.push((cut.first, from, first));
        left.push((set & !cut.first, from_second, second));
    }
    let placed = placed.into_iter();
    placed.map(|part| part.expect("each part once")).collect()
}

/// The way of a part that has the largest scale in a room.
fn best(part: &Part, size: [i64; 2]) -> Option<Placed> {
    let mut best: Option<Placed> = None;
    for way in &part.ways {
        let Way { cells, scale } = way(size);
        if let Some(scale) = scale
            && best.as_ref().is_none_or(|best| scale > best.scale)
        {
            best = Some(Placed { cells, scale });
        }
    }
    best
}

fn best_cut(worth: &[f64], set: usize, across: usize, up: usize) -> (f64, Option<Cut>) {
    let mut best = (f64::NEG_INFINITY, None);
    let lowest = set.isolate_lowest_one();
    for first in (lowest..set).filter(|first| first & !set == 0 && first & lowest != 0) {
        let second = set & !first;
        for (is_across, size) in [(false, up), (true, across)] {
            for at in 1..size {
                let found = if is_across {
                    worth[index(first, at, up)] + worth[index(second, across - at, up)]
                } else {
                    worth[index(first, across, at)] + worth[index(second, across, up - at)]
                };
                if found > best.0 {
                    let cut = Cut {
                        first,
                        at,
                        is_across,
                    };
                    best = (found, Some(cut));
                }
            }
        }
    }
    best
}
