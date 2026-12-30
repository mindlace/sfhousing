//! The points of a building without its trees: those at the places that the file's review excuses as
//! one. A review keeps no more of a place than its kind, its size and its bounds, so the places are
//! worked out again, as `review` did, and each has to be among them, moved by little if at all.

use std::sync::Arc;

use serde::Deserialize;
use sfh_measure::{CELL_M, Grid, Patch, Points, REVIEW_LIMITS, patches, without_places};

use super::times::Stage;
use super::try_shape::{Checked, Meshes};
use super::{Job, Placed, Stop, within_reach};
use crate::review::{hundredths, kind_name};
use crate::{Ask, LeftOut};

/// Each side of a place that was found again is this near where the review has it, or nearer: two
/// cells of the grid, which lies otherwise once a building's outline or its origin has moved.
const MOVED_M: f64 = 0.5;
/// And the smaller of the two areas is this share of the larger, or more.
const LEAST_SHARE: f64 = 0.8;

/// The places that a review in date lists.
#[derive(Debug, Default, Deserialize)]
pub struct Listed {
    /// Those whose points are to be left out.
    pub trees: Vec<Place>,
    /// All others, which no tree may be mistaken for.
    pub others: Vec<Place>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    kind: String,
    area_m2: f64,
    bounds: [f64; 4],
}

impl Place {
    /// The patch as a review would list it.
    fn of(patch: &Patch) -> Place {
        Place {
            kind: kind_name(patch.kind).to_owned(),
            area_m2: hundredths(patch.area_m2),
            bounds: patch.bounds.map(hundredths),
        }
    }

    fn is_about(&self, other: &Place) -> bool {
        let sides = self.bounds.iter().zip(&other.bounds);
        let (one, two) = (self.area_m2, other.area_m2);
        self.kind == other.kind
            && one.min(two) >= LEAST_SHARE * one.max(two)
            && sides.into_iter().all(|(a, b)| (a - b).abs() <= MOVED_M)
    }
}

/// A place that is there now.
struct There {
    place: Place,
    /// The lower left corner of each of its cells, the outermost too, which the bounds leave out.
    ground: Vec<[f64; 2]>,
}

impl There {
    fn of(patch: &Patch, grid: &Grid) -> There {
        let corner = |(row, column): &(usize, usize)| {
            let along = |start: f64, cell: usize| start + cell as f64 * CELL_M;
            [along(grid.x0, *column), along(grid.y0, *row)]
        };
        There {
            place: Place::of(patch),
            ground: patch.cells.iter().map(corner).collect(),
        }
    }

    /// Whether any of its ground is within the other's bounds, which are not all of the other's
    /// ground. So once the ground has moved, a thin edge of another listed place can still go out
    /// with the tree: the outermost cells of its arm, or a strip that it lost by `MOVED_M`.
    fn stands_in(&self, other: &There) -> bool {
        let [x0, y0, x1, y1] = other.place.bounds;
        let mut ground = self.ground.iter();
        ground.any(|[x, y]| (x0..=x1).contains(x) && (y0..=y1).contains(y))
    }
}

impl Listed {
    /// Which of the places that are there now is the tree: the one that is just as listed, or the
    /// only one about there. The second may as well be another place that moved, or the tree and
    /// another in one. So it counts only when every other place of the review is found again too,
    /// each as one of its own, and the tree stands on the ground of none.
    fn found(&self, tree: &Place, now: &[There]) -> Option<usize> {
        let tree_now = again(tree, now)?;
        if now[tree_now].place == *tree {
            return Some(tree_now);
        }
        let mut taken = vec![tree_now];
        let listed = self.trees.iter().chain(&self.others);
        for other in listed.filter(|other| *other != tree) {
            let other_now = again(other, now)?;
            if taken.contains(&other_now) || now[tree_now].stands_in(&now[other_now]) {
                return None;
            }
            taken.push(other_now);
        }
        Some(tree_now)
    }
}

/// The place that is just as listed, or the only one about there.
fn again(listed: &Place, now: &[There]) -> Option<usize> {
    if let Some(same) = now.iter().position(|there| there.place == *listed) {
        return Some(same);
    }
    let mut about = (0..now.len()).filter(|&k| listed.is_about(&now[k].place));
    match (about.next(), about.next()) {
        (Some(only), None) => Some(only),
        _ => None,
    }
}

/// The building's points without those at the places, and how many that left out.
pub fn left_out(
    job: &Job,
    placed: &Placed,
    name: &str,
    text: &str,
    listed: &Listed,
) -> Result<(Arc<Points>, LeftOut), Stop> {
    let (checked, bytes) = job.ask::<Checked>(&Ask::Check {
        towers_dir: job.towers_dir(),
        name: name.to_owned(),
        text: text.to_owned(),
    })?;
    let bid = &placed.bid;
    if !checked.ok {
        return Err(Stop::cannot(format!(
            "{name}: it has a fault: scripts/assay try {bid} says why: no score"
        )));
    }
    // as `review` measures it: cut by lot, in its own outline
    let pieces = Meshes::of(&bytes, checked.triangles)?.pieces;
    let cut = within_reach(&placed.site, pieces).map_err(Stop::Failed)?;
    let (cloud, all) = job.cloud(placed, Some(&cut.triangles))?;
    job.times.of(Stage::Measuring, || {
        let found = patches(&cloud, &placed.site, &cut.triangles, REVIEW_LIMITS);
        let there = |patch| There::of(patch, &cloud.grid);
        let now: Vec<There> = found.iter().map(there).collect();
        let mut places = Vec::new();
        for tree in &listed.trees {
            let Some(k) = listed.found(tree, &now) else {
                let [x0, y0, x1, y1] = tree.bounds;
                return Err(Stop::cannot(format!(
                    "{name}: its review excuses a tree of {} m2 at x {x0} to {x1}, y {y0} to {y1}, \
                     and the points show no such place apart from the others: no score. Run \
                     scripts/assay review {bid} and judge it again",
                    tree.area_m2
                )));
            };
            places.push(&found[k]);
        }
        let (points, own) = without_places(&all, &cloud, &places);
        let left_out = LeftOut {
            places: places.len(),
            points: own,
        };
        Ok((Arc::new(points), left_out))
    })
}

#[cfg(test)]
mod tests {
    use sfh_measure::PatchKind;

    use super::*;

    fn place(kind: &str, area_m2: f64, bounds: [f64; 4]) -> Place {
        Place {
            kind: kind.to_owned(),
            area_m2,
            bounds,
        }
    }

    /// The places alone; whose ground is whose is not looked at.
    fn there(places: &[Place]) -> Vec<There> {
        let alone = |place: &Place| There {
            place: place.clone(),
            ground: vec![],
        };
        places.iter().map(alone).collect()
    }

    #[test]
    fn a_tree_is_found_again_when_it_moved_by_little_and_is_never_taken_for_another_place() {
        let tree = place("missing", 20.0, [0.0, 0.0, 4.0, 5.0]);
        let moved = |by: f64| place("missing", 20.0, [by, 0.0, 4.0 + by, 5.0]);
        let alone = Listed {
            trees: vec![tree.clone()],
            others: vec![],
        };
        let far = moved(30.0);
        assert_eq!(
            alone.found(&tree, &there(&[far.clone(), tree.clone()])),
            Some(1)
        );
        assert_eq!(
            alone.found(&tree, &there(&[far.clone(), moved(0.5)])),
            Some(1)
        );
        // the one that is just as listed goes before one beside it
        assert_eq!(
            alone.found(&tree, &there(&[moved(0.25), tree.clone()])),
            Some(1)
        );
        for now in [
            vec![],
            vec![far],
            vec![moved(0.75)],
            // of another kind, grown by a wing, and one of two
            vec![place("whose", 20.0, tree.bounds)],
            vec![place("missing", 26.0, tree.bounds)],
            vec![moved(0.25), moved(-0.25)],
        ] {
            assert_eq!(alone.found(&tree, &there(&now)), None, "{now:?}");
        }

        // what is there now may as well be a place that the review leaves unexplained, or another tree
        let near = moved(0.75);
        let both = Listed {
            trees: vec![tree.clone()],
            others: vec![near.clone()],
        };
        assert_eq!(both.found(&tree, &there(&[moved(0.5)])), None);
        assert_eq!(both.found(&tree, &there(std::slice::from_ref(&near))), None);
        assert_eq!(
            both.found(&tree, &there(&[near.clone(), tree.clone()])),
            Some(1)
        );
        let trees = Listed {
            trees: vec![tree.clone(), near],
            others: vec![],
        };
        assert_eq!(trees.found(&tree, &there(&[moved(0.5)])), None);
    }

    /// A tree in an L about the corner where a wing stands that the review leaves unexplained.
    fn tree_and_wing() -> (Place, Place) {
        (
            place("missing", 320.0, [0.0, 0.0, 20.0, 20.0]),
            place("missing", 56.0, [12.5, 12.5, 20.0, 20.0]),
        )
    }

    #[test]
    fn a_tree_that_another_place_has_joined_is_not_found() {
        let (tree, wing) = tree_and_wing();
        let joined = place("missing", 378.0, tree.bounds);
        let wing_is_other = Listed {
            trees: vec![tree.clone()],
            others: vec![wing.clone()],
        };
        assert_eq!(
            wing_is_other.found(&tree, &there(std::slice::from_ref(&joined))),
            None
        );
        let both_trees = Listed {
            trees: vec![tree.clone(), wing],
            others: vec![],
        };
        assert_eq!(both_trees.found(&tree, &there(&[joined])), None);
    }

    #[test]
    fn a_place_that_moved_to_where_the_tree_was_is_not_taken_for_it() {
        let at = |x: f64| place("missing", 20.0, [x, 0.0, x + 4.0, 5.0]);
        let tree = at(0.0);
        let listed = Listed {
            trees: vec![tree.clone()],
            others: vec![at(1.0)],
        };
        // 0.6 m towards the tree, which is gone: nearer to the tree's place than to its own
        assert_eq!(listed.found(&tree, &there(&[at(0.4)])), None);
        // both moved, each by little
        assert_eq!(listed.found(&tree, &there(&[at(0.9), at(-0.1)])), Some(1));
        assert_eq!(listed.found(&tree, &there(&[at(1.3), at(0.2)])), Some(1));
    }

    #[test]
    fn a_tree_that_took_ground_of_another_place_is_not_found() {
        let (tree, wing) = tree_and_wing();
        let listed = Listed {
            trees: vec![tree.clone()],
            others: vec![wing.clone()],
        };
        let now = |ground: Vec<[f64; 2]>| {
            let grown = place("missing", 326.0, tree.bounds);
            let mut now = there(&[grown, place("missing", 50.0, wing.bounds)]);
            now[0].ground = ground;
            now
        };
        // the L goes about the wing, or a part of it stands on the wing's ground
        assert_eq!(
            listed.found(&tree, &now(vec![[5.0, 5.0], [12.0, 19.0]])),
            Some(0)
        );
        assert_eq!(
            listed.found(&tree, &now(vec![[5.0, 5.0], [13.0, 19.0]])),
            None
        );
    }

    #[test]
    fn the_ground_of_a_place_goes_along_x_by_its_columns_and_along_y_by_its_rows() {
        let grid = Grid {
            x0: -10.0,
            y0: 5.0,
            rows: 4,
            columns: 40,
        };
        // three cells side by side, far along x
        let patch = Patch {
            kind: PatchKind::Missing,
            narrow: false,
            area_m2: 0.19,
            volume_m3: 1.0,
            survey_top: Some(6.0),
            model_top: 0.0,
            on_neighbours_ground: false,
            neighbour: None,
            bounds: [-2.5, 5.25, -1.75, 5.5],
            cells: vec![(1, 30), (1, 31), (1, 32)],
        };
        let there = There::of(&patch, &grid);
        assert_eq!(there.ground, [[-2.5, 5.25], [-2.25, 5.25], [-2.0, 5.25]]);
        assert!(there.stands_in(&There::of(&patch, &grid)));
    }
}
