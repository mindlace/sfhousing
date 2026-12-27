//! Triangles in space: their size, places spread over them, and how far a point is from one.

use crate::Triangle;
use crate::chance::Chance;

type Place = [f64; 3];

fn less(a: Place, b: Place) -> Place {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn dot(a: Place, b: Place) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Place, b: Place) -> Place {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

pub(crate) fn length(a: Place) -> f64 {
    dot(a, a).sqrt()
}

/// The triangle's normal, twice its area long.
pub(crate) fn normal([a, b, c]: &Triangle) -> Place {
    cross(less(*b, *a), less(*c, *a))
}

pub(crate) fn area(triangle: &Triangle) -> f64 {
    length(normal(triangle)) / 2.0
}

/// Places on triangles, and the triangle of each.
pub(crate) struct Spread {
    pub places: Vec<Place>,
    pub of: Vec<u32>,
}

/// `count` places spread evenly over the triangles, whose areas are given.
pub(crate) fn spread(
    triangles: &[Triangle],
    areas: &[f64],
    count: usize,
    chance: &mut Chance,
) -> Spread {
    let of = chance.weighted(areas, count);
    let mut place = |k: &u32| {
        let [a, b, c] = triangles[*k as usize];
        let (mut to_b, mut to_c) = (chance.share(), chance.share());
        if to_b + to_c > 1.0 {
            (to_b, to_c) = (1.0 - to_b, 1.0 - to_c);
        }
        [0, 1, 2].map(|k| a[k] + to_b * (b[k] - a[k]) + to_c * (c[k] - a[k]))
    };
    Spread {
        places: of.iter().map(&mut place).collect(),
        of,
    }
}

/// How far the point is from the triangle.
pub(crate) fn away(at: Place, triangle: &Triangle) -> f64 {
    let [a, b, c] = *triangle;
    let edges = [(a, b), (b, c), (c, a)];
    let normal = normal(triangle);
    let long = length(normal).max(1e-12);
    let normal = normal.map(|along| along / long);
    let height = dot(less(at, a), normal);
    let foot = [0, 1, 2].map(|k| at[k] - height * normal[k]);
    let over = |(p, q): (Place, Place)| dot(cross(less(q, p), less(foot, p)), normal) >= 0.0;
    if edges.into_iter().all(over) {
        return height.abs();
    }
    let from_edge = |(p, q): (Place, Place)| {
        let along = less(q, p);
        let share = dot(less(at, p), along) / dot(along, along).max(1e-12);
        let share = share.clamp(0.0, 1.0);
        length([0, 1, 2].map(|k| at[k] - p[k] - share * along[k]))
    };
    edges
        .map(from_edge)
        .into_iter()
        .fold(f64::INFINITY, f64::min)
}

#[cfg(test)]
mod tests {
    use super::*;

    const HALF: Triangle = [[0.0, 0.0, 0.0], [4.0, 0.0, 0.0], [0.0, 4.0, 0.0]];

    #[test]
    fn a_point_is_as_far_as_the_nearest_place_of_the_triangle() {
        let near = |at: Place, by: f64| {
            let turned = [HALF[0], HALF[2], HALF[1]];
            assert!((away(at, &HALF) - by).abs() < 1e-12, "{at:?}");
            assert!((away(at, &turned) - by).abs() < 1e-12, "{at:?}");
        };
        near([1.0, 1.0, -3.0], 3.0); // over the inside
        near([1.0, -2.0, 0.0], 2.0); // off an edge
        near([-3.0, -4.0, 0.0], 5.0); // off a corner
        near([4.0, 4.0, 0.0], 8f64.sqrt()); // off the long edge
        near([7.0, 0.0, 4.0], 5.0);
    }

    #[test]
    fn places_are_spread_by_area_and_lie_on_their_triangles() {
        let small = HALF.map(|corner| corner.map(|along| along / 2.0 + 10.0));
        let triangles = [HALF, small];
        let areas = [area(&HALF), area(&small)];
        assert_eq!(areas, [8.0, 2.0]);
        let spread = spread(&triangles, &areas, 10_000, &mut Chance::new());
        for (at, of) in spread.places.iter().zip(&spread.of) {
            assert!(away(*at, &triangles[*of as usize]) < 1e-9);
        }
        let on_small = spread.of.iter().filter(|of| **of == 1).count();
        assert!(on_small.abs_diff(2000) < 150, "{on_small}");
        let middle = spread
            .places
            .iter()
            .filter(|at| at[0] < 1.0 && at[2] == 0.0);
        // the strip next to an edge is 7 of the 16 square metres twice the triangle has
        assert!(middle.count().abs_diff(3500) < 200);
    }
}
