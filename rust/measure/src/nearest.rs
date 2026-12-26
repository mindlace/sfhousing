//! The nearest of many places.

use std::num::NonZero;

use kiddo::{ImmutableKdTree, SquaredEuclidean};

/// Places in a tree; none of no places.
pub(crate) struct Places(Option<ImmutableKdTree<f64, 3>>);

impl Places {
    pub(crate) fn of(places: &[[f64; 3]]) -> Places {
        let tree = || ImmutableKdTree::new_from_slice(places).expect("fewer than a u32 counts");
        Places((!places.is_empty()).then(tree))
    }

    /// Metres to the nearest place; infinite when there is none.
    pub(crate) fn away(&self, at: &[f64; 3]) -> f64 {
        self.0.as_ref().map_or(f64::INFINITY, |tree| {
            let nearest = tree
                .query(at)
                .nearest_one::<SquaredEuclidean<f64>>()
                .execute();
            nearest.distance.sqrt()
        })
    }

    /// Where the `count` nearest stand in the list the places came in; fewer when it is shorter.
    pub(crate) fn nearest(
        &self,
        at: &[f64; 3],
        count: NonZero<usize>,
    ) -> impl Iterator<Item = usize> {
        let near = self.0.iter().flat_map(move |tree| {
            tree.query(at)
                .nearest_n::<SquaredEuclidean<f64>>(count)
                .execute()
        });
        near.map(|one| one.item as usize)
    }
}
