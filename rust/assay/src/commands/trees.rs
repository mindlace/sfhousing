//! The points of a building without its trees: those at the places that the file's review excuses as
//! one. A review keeps no more of a place than its kind, its size and its bounds, so the places are
//! worked out again, as `review` did, and each has to be among them, moved by little if at all.

use std::sync::Arc;

use serde::Deserialize;
use sfh_measure::{Patch, Points, REVIEW_LIMITS, patches, without_places};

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

impl Listed {
    /// Which of the places that are there now is the tree: the one that is just as listed, or the
    /// only one about there, if it is about no other place of the review.
    fn found(&self, tree: &Place, now: &[Place]) -> Option<usize> {
        if let Some(same) = now.iter().position(|place| place == tree) {
            return Some(same);
        }
        let mut about = (0..now.len()).filter(|&k| tree.is_about(&now[k]));
        let (Some(only), None) = (about.next(), about.next()) else {
            return None;
        };
        let mut listed = self.trees.iter().chain(&self.others);
        let is_anothers = listed.any(|other| other != tree && other.is_about(&now[only]));
        (!is_anothers).then_some(only)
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
        let now: Vec<Place> = found.iter().map(Place::of).collect();
        let mut places = Vec::new();
        for tree in &listed.trees {
            let Some(k) = listed.found(tree, &now) else {
                let [x0, y0, x1, y1] = tree.bounds;
                return Err(Stop::cannot(format!(
                    "{name}: its review excuses a tree of {} m2 at x {x0} to {x1}, y {y0} to {y1}, \
                     and the points show no such place: no score. Run scripts/assay review {bid} \
                     and judge it again",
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
    use super::*;

    fn place(kind: &str, area_m2: f64, bounds: [f64; 4]) -> Place {
        Place {
            kind: kind.to_owned(),
            area_m2,
            bounds,
        }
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
        assert_eq!(alone.found(&tree, &[far.clone(), tree.clone()]), Some(1));
        assert_eq!(alone.found(&tree, &[far.clone(), moved(0.5)]), Some(1));
        // the one that is just as listed goes before one beside it
        assert_eq!(alone.found(&tree, &[moved(0.25), tree.clone()]), Some(1));
        for now in [
            vec![],
            vec![far],
            vec![moved(0.75)],
            // of another kind, grown by a wing, and one of two
            vec![place("whose", 20.0, tree.bounds)],
            vec![place("missing", 26.0, tree.bounds)],
            vec![moved(0.25), moved(-0.25)],
        ] {
            assert_eq!(alone.found(&tree, &now), None, "{now:?}");
        }

        // what is there now may as well be a place that the review leaves unexplained, or another tree
        let near = moved(0.75);
        let both = Listed {
            trees: vec![tree.clone()],
            others: vec![near.clone()],
        };
        assert_eq!(both.found(&tree, &[moved(0.5)]), None);
        assert_eq!(both.found(&tree, std::slice::from_ref(&near)), None);
        assert_eq!(both.found(&tree, &[near.clone(), tree.clone()]), Some(1));
        let trees = Listed {
            trees: vec![tree.clone(), near],
            others: vec![],
        };
        assert_eq!(trees.found(&tree, &[moved(0.5)]), None);
    }
}
