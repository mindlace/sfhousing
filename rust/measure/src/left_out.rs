//! The points that count for no shape: those at the places a review excuses as trees.

use crate::{Cloud, Patch, Points};

/// The points without all that stand over the places, whatever their height: under a tree they are
/// its trunk, its yard or a roof seen through it. And how many of them are the building's own.
/// `cloud` is the one that the places were found on, and `all` are the points it is of.
pub fn without_places(all: &Points, cloud: &Cloud, places: &[&Patch]) -> (Points, usize) {
    let grid = &cloud.grid;
    let mut is_out = vec![false; cloud.mask.cells.len()];
    for (row, column) in places.iter().flat_map(|place| &place.cells) {
        is_out[row * grid.columns + column] = true;
    }
    let is_out = |[x, y, _]: &[f64; 3]| grid.holds([*x, *y]) && is_out[grid.index([*x, *y])];
    let own = cloud.points.xyz.iter().enumerate();
    let own = own
        .filter(|(i, at)| cloud.counted(*i) && is_out(at))
        .count();
    let (xyz, noise) = (all.xyz.iter().zip(&all.noise))
        .filter(|(at, _)| !is_out(at))
        .map(|(at, noise)| (*at, *noise))
        .unzip();
    (Points { xyz, noise }, own)
}
