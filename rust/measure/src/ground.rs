use std::f64::consts::PI;

use geo::algorithm::buffer::{Buffer, BufferStyle, LineJoin};
use geo::{
    Area, BooleanOps, BoundingRect, Closest, ClosestPoint, Contains, Coord, Covers, Distance,
    Euclidean, Intersects, Line, LineString, MapCoords, MinimumRotatedRect, MultiPolygon, Orient,
    Point, Polygon, Simplify, Triangle, orient::Direction, unary_union,
};

use crate::Frame;

/// The step of a buffer's round corner, in radians: shapely's, 16 to a quarter turn, so that a
/// building's reach and grid start where the Python's do. The middle of a step is 1.2 mm short of
/// the true distance for each metre. At an outer corner whose turn is no whole number of steps this
/// takes one step more than shapely, and the two lie up to 1.3 mm apart there.
const CORNER_STEP: f64 = PI / 32.0;

/// Corners of triangles closer than this are the same one. Each triangle has its own copy of a corner
/// that it shares, and turning a frame or joining solids leaves the copies nanometres apart. The
/// edges between them then lie almost on each other: the union cuts them where they cross, which
/// moves them, and cuts them again, up to minutes and gigabytes for a model of 13,000 triangles. A
/// mesh has numbers of 32 bits, whose steps are 0.015 mm from 128 m on. At 0.1 mm the outline takes
/// in other points of a large building, and moves its roof error by a centimetre.
const CORNER_M: f64 = 2e-5;
/// A ring round no more ground than this is dropped: 1 cm by 1 cm, or 5 m of a sliver as wide as
/// `CORNER_M`.
const LEAST_RING_M2: f64 = 1e-4;
/// The union takes so many polygons at once. An edge that ends within another's length can still lie
/// almost on it, and cuts then only what is in its own part.
const JOINED_AT_ONCE: usize = 32;

/// Ground as polygons, made from rings read even-odd: a ring inside another is a hole in it.
#[derive(Debug, Clone, PartialEq)]
pub struct Ground(MultiPolygon<f64>);

impl Ground {
    /// The rings may be closed or open, wound either way, and may cross themselves.
    ///
    /// Two odd rings are read otherwise than the Python read them. Where a ring runs back along its
    /// own edges, what it goes round twice is no ground here, and was ground there. A flat ring is
    /// left out here, and there it was a line, whose near points were read. No building measured in
    /// both had either.
    pub fn from_rings(rings: &[Vec<[f64; 2]>]) -> Ground {
        let polygons = rings
            .iter()
            .filter(|ring| ring.len() >= 3)
            .map(|ring| Polygon::new(LineString::from(ring.clone()), vec![]))
            .collect();
        // one ring a polygon, joined with nothing by the even-odd rule
        Ground(MultiPolygon(polygons).union(&nothing()))
    }

    /// Polygons that are apart, each a ring round ground and then those round its holes. Every ring
    /// is closed and crosses none. They are kept as they are: `from_rings` starts them elsewhere.
    pub(crate) fn from_polygons(polygons: impl Iterator<Item = Vec<Vec<[f64; 2]>>>) -> Ground {
        let polygon = |rings: Vec<Vec<[f64; 2]>>| {
            let mut rings = rings.into_iter().map(LineString::from);
            let round = rings.next().unwrap_or_else(LineString::empty);
            Polygon::new(round, rings.collect())
        };
        Ground(MultiPolygon(polygons.map(polygon).collect()))
    }

    /// The ground under any of the triangles, wound either way, to `CORNER_M`.
    pub(crate) fn under(triangles: &[[[f64; 2]; 3]]) -> Ground {
        let mut polygons: Vec<Polygon<f64>> = triangles
            .iter()
            .map(|corners| corners.map(|at| at.map(|along| (along / CORNER_M).round() * CORNER_M)))
            .map(|corners| Polygon::new(LineString::from(corners.to_vec()), vec![]))
            .filter(|triangle| triangle.unsigned_area() > 0.0)
            // the union counts turns, so all have to turn one way
            .map(|triangle| triangle.orient(Direction::Default))
            .collect();
        Ground(joined(&mut polygons)).tidy()
    }

    /// The ground less what is finer than `CORNER_M`: the corners that close together and the rings
    /// that thin. A union leaves them where edges lie almost on each other, and the next work on the
    /// ground would take as long over them as `CORNER_M` tells.
    fn tidy(self) -> Ground {
        let has_ground = |ring: &LineString<f64>| ring_area(ring) > LEAST_RING_M2;
        let polygons = self.0.simplify(CORNER_M).into_iter().filter_map(|polygon| {
            let (round, mut holes) = polygon.into_inner();
            holes.retain(has_ground);
            has_ground(&round).then(|| Polygon::new(round, holes))
        });
        // two rings that came close may cross now, and the union parts them
        Ground(MultiPolygon::from_iter(polygons).union(&nothing()))
    }

    /// Every ring, outer ones and holes, each closed: its last place is its first.
    pub fn rings(&self) -> Vec<Vec<[f64; 2]>> {
        let places = |ring: &LineString<f64>| ring.coords().map(|at| [at.x, at.y]).collect();
        self.0
            .iter()
            .flat_map(|polygon| std::iter::once(polygon.exterior()).chain(polygon.interiors()))
            .map(places)
            .collect()
    }

    /// Whether the place is on the ground or its edge.
    pub fn contains(&self, at: [f64; 2]) -> bool {
        self.0.intersects(&Point::from(at))
    }

    /// Metres from the place to the ground: 0 on it, infinite when there is none.
    pub fn distance(&self, at: [f64; 2]) -> f64 {
        let at = Point::from(at);
        self.0
            .iter()
            .map(|polygon| Euclidean.distance(&at, polygon))
            .fold(f64::INFINITY, f64::min)
    }

    /// Metres from the place to the ground's edge, on it or off it; infinite when there is none.
    pub(crate) fn edge_distance(&self, at: [f64; 2]) -> f64 {
        let at = Point::from(at);
        let polygons = self.0.iter();
        polygons
            .flat_map(|polygon| std::iter::once(polygon.exterior()).chain(polygon.interiors()))
            .map(|ring| Euclidean.distance(&at, ring))
            .fold(f64::INFINITY, f64::min)
    }

    /// Metres between two grounds: 0 where they meet, infinite when one is none.
    pub(crate) fn away(&self, other: &Ground) -> f64 {
        let pairs = self
            .0
            .iter()
            .flat_map(|one| other.0.iter().map(move |another| (one, another)));
        pairs
            .map(|(one, another)| Euclidean.distance(one, another))
            .fold(f64::INFINITY, f64::min)
    }

    /// The corners of the least rectangle about the ground, the first once more at the end; none
    /// when there is no ground.
    pub(crate) fn least_rectangle(&self) -> Vec<[f64; 2]> {
        let rectangle = self.0.minimum_rotated_rect();
        rectangle.map_or(vec![], |rectangle| {
            rectangle
                .exterior()
                .coords()
                .map(|at| [at.x, at.y])
                .collect()
        })
    }

    /// The ground as it lies in the frame, corner by corner.
    pub(crate) fn in_frame(&self, frame: &Frame) -> Ground {
        Ground(self.0.map_coords(|at| frame.to_local(at.into()).into()))
    }

    /// Each polygon as a ground of its own: its first ring is round it, and the others are holes.
    pub(crate) fn polygons(&self) -> impl Iterator<Item = Ground> {
        let one = |polygon: &Polygon<f64>| Ground(MultiPolygon(vec![polygon.clone()]));
        self.0.iter().map(one)
    }

    /// The ground's nearest place, the place itself on it; none when there is no ground.
    pub(crate) fn nearest(&self, at: [f64; 2]) -> Option<[f64; 2]> {
        match self.0.closest_point(&Point::from(at)) {
            Closest::Intersection(place) | Closest::SinglePoint(place) => Some(place.into()),
            Closest::Indeterminate => None,
        }
    }

    /// Whether all of the triangle is on the ground. It may be flat: a line or a place.
    pub(crate) fn covers(&self, corners: [[f64; 2]; 3]) -> bool {
        if !corners.iter().all(|corner| self.contains(*corner)) {
            return false;
        }
        let [a, b, c] = corners.map(Coord::from);
        let edges = [Line::new(a, b), Line::new(b, c), Line::new(c, a)];
        if !edges.iter().all(|edge| self.0.covers(edge)) {
            return false;
        }
        // a hole within the triangle touches none of its edges
        let triangle = Triangle::new(a, b, c);
        let mut holes = self.0.iter().flat_map(|polygon| polygon.interiors());
        !holes.any(|hole| triangle.contains(&hole.0[0]))
    }

    /// The ground and all within `metres` of it, its corners round.
    pub fn buffer(&self, metres: f64) -> Ground {
        let style = BufferStyle::new(metres).line_join(LineJoin::Round(CORNER_STEP));
        Ground(self.0.buffer_with_style(style))
    }

    /// The ground with every hole in it filled, and what stands in one a part of it.
    pub(crate) fn filled(&self) -> Ground {
        let outlines = self.0.iter().map(|polygon| polygon.exterior().clone());
        let whole: Vec<_> = outlines.map(|ring| Polygon::new(ring, vec![])).collect();
        Ground(unary_union(&whole))
    }

    /// The ground with its gaps narrower than twice `metres` filled.
    pub(crate) fn closed(&self, metres: f64) -> Ground {
        self.buffer(metres).tidy().buffer(-metres)
    }

    pub fn union(&self, other: &Ground) -> Ground {
        Ground(self.0.union(&other.0))
    }

    /// The ground that is not in `other`.
    pub fn less(&self, other: &Ground) -> Ground {
        Ground(self.0.difference(&other.0))
    }

    /// x0, y0, x1, y1; none when there is no ground.
    pub fn bounds(&self) -> Option<[f64; 4]> {
        let b = self.0.bounding_rect()?;
        Some([b.min().x, b.min().y, b.max().x, b.max().y])
    }

    pub fn area(&self) -> f64 {
        self.0.unsigned_area()
    }

    pub fn is_empty(&self) -> bool {
        self.0.0.is_empty()
    }
}

/// The union of polygons that turn one way: of each half of them, by where they lie, and then of the
/// two. They are sorted by it.
fn joined(polygons: &mut [Polygon<f64>]) -> MultiPolygon<f64> {
    if polygons.len() <= JOINED_AT_ONCE {
        return unary_union(&*polygons);
    }
    let first = |polygon: &Polygon<f64>| polygon.exterior().0[0];
    let along = |axis: fn(Coord<f64>) -> f64| {
        let places = polygons.iter().map(|polygon| axis(first(polygon)));
        let ends = places.fold([f64::INFINITY, f64::NEG_INFINITY], |[least, most], at| {
            [least.min(at), most.max(at)]
        });
        ends[1] - ends[0]
    };
    let axis: fn(Coord<f64>) -> f64 = if along(|at| at.x) > along(|at| at.y) {
        |at| at.x
    } else {
        |at| at.y
    };
    polygons.sort_by(|a, b| axis(first(a)).total_cmp(&axis(first(b))));
    let (one, other) = polygons.split_at_mut(polygons.len() / 2);
    joined(one).union(&joined(other))
}

fn ring_area(ring: &LineString<f64>) -> f64 {
    Polygon::new(ring.clone(), vec![]).unsigned_area()
}

fn nothing() -> MultiPolygon<f64> {
    MultiPolygon(vec![])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(x0: f64, y0: f64, side: f64) -> Vec<[f64; 2]> {
        vec![
            [x0, y0],
            [x0 + side, y0],
            [x0 + side, y0 + side],
            [x0, y0 + side],
        ]
    }

    #[test]
    fn a_ring_inside_another_is_a_hole() {
        let ground = Ground::from_rings(&[square(0.0, 0.0, 10.0), square(3.0, 3.0, 4.0)]);
        assert!(ground.contains([1.0, 1.0]));
        assert!(!ground.contains([5.0, 5.0]));
        assert!((ground.distance([5.0, 5.0]) - 2.0).abs() < 1e-6);
        assert!((ground.area() - 84.0).abs() < 1e-6);
    }

    #[test]
    fn rings_apart_are_all_ground() {
        let ground = Ground::from_rings(&[square(0.0, 0.0, 1.0), square(4.0, 0.0, 1.0)]);
        assert!(ground.contains([0.5, 0.5]) && ground.contains([4.5, 0.5]));
        assert_eq!(ground.distance([4.5, 0.5]), 0.0);
        assert!((ground.distance([2.0, 0.5]) - 1.0).abs() < 1e-6);
        let bounds = ground.bounds().unwrap();
        for (found, side) in bounds.iter().zip([0.0, 0.0, 5.0, 1.0]) {
            assert!((found - side).abs() < 1e-6);
        }
    }

    #[test]
    fn a_buffer_reaches_its_distance_past_an_edge_and_past_a_corner() {
        let ground = Ground::from_rings(&[square(0.0, 0.0, 10.0)]).buffer(2.0);
        let past_corner = |metres: f64| [10.0 + metres / 2f64.sqrt(), 10.0 + metres / 2f64.sqrt()];
        assert_eq!(ground.distance([11.99, 5.0]), 0.0);
        assert_eq!(ground.distance(past_corner(1.99)), 0.0);
        assert!(ground.distance([12.01, 5.0]) > 0.0);
        assert!(ground.distance(past_corner(2.01)) > 0.0);
    }

    #[test]
    fn a_round_corner_has_shapelys_sixteen_steps() {
        let ground = Ground::from_rings(&[square(0.0, 0.0, 10.0)]).buffer(2.0);
        // the square, its four sides' strips, and a circle of 64 sides
        let circle = 32.0 * 4.0 * (PI / 32.0).sin();
        assert!((ground.area() - (180.0 + circle)).abs() < 1e-6);
    }

    #[test]
    fn a_ground_less_itself_is_empty() {
        let ground = Ground::from_rings(&[square(0.0, 0.0, 10.0)]);
        let none = ground.less(&ground);
        assert!(none.is_empty());
        assert_eq!(none.area(), 0.0);
        assert_eq!(none.bounds(), None);
        assert!(!none.contains([5.0, 5.0]));
        assert_eq!(none.distance([5.0, 5.0]), f64::INFINITY);
        assert!(none.buffer(2.0).is_empty());
    }

    #[test]
    fn grounds_join_and_one_is_taken_from_another() {
        let left = Ground::from_rings(&[square(0.0, 0.0, 10.0)]);
        let right = Ground::from_rings(&[square(5.0, 0.0, 10.0)]);
        assert!((left.union(&right).area() - 150.0).abs() < 1e-6);
        assert!((left.less(&right).area() - 50.0).abs() < 1e-6);
    }

    #[test]
    fn a_ring_that_crosses_itself_is_ground() {
        let bow = vec![[0.0, 0.0], [10.0, 10.0], [10.0, 0.0], [0.0, 10.0]];
        let ground = Ground::from_rings(&[bow]);
        assert!((ground.area() - 50.0).abs() < 1e-6);
        assert!(ground.contains([1.0, 5.0]) && ground.contains([9.0, 5.0]));
        assert!(!ground.contains([5.0, 1.0]));
        assert!(!ground.buffer(1.0).is_empty());
    }

    #[test]
    fn a_ground_gives_its_rings_closed() {
        let ground = Ground::from_rings(&[square(0.0, 0.0, 10.0), square(3.0, 3.0, 4.0)]);
        let rings = ground.rings();
        let sizes: Vec<usize> = rings.iter().map(Vec::len).collect();
        assert_eq!(sizes, [5, 5]);
        assert!(rings.iter().all(|ring| ring.first() == ring.last()));
        let same = Ground::from_polygons(std::iter::once(rings.clone()));
        assert_eq!(same.rings(), rings);
        assert!((same.area() - 84.0).abs() < 1e-6);
    }

    #[test]
    fn triangles_wound_either_way_are_one_ground() {
        let (a, b, c, d) = ([0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]);
        // the two halves of a square, and one of them again, the other way round
        let ground = Ground::under(&[[a, b, c], [a, d, c], [a, c, b]]);
        assert!((ground.area() - 100.0).abs() < 1e-6);
        assert!(Ground::under(&[]).is_empty());
    }

    #[test]
    fn a_triangle_is_covered_when_none_of_it_is_off_the_ground() {
        let ground = Ground::from_rings(&[square(0.0, 0.0, 10.0), square(4.0, 4.0, 1.0)]);
        assert!(ground.covers([[1.0, 1.0], [3.0, 1.0], [1.0, 3.0]]));
        assert!(!ground.covers([[1.0, 1.0], [11.0, 1.0], [1.0, 3.0]]));
        // round the hole, and across it as a line
        assert!(!ground.covers([[1.0, 1.0], [9.0, 1.0], [5.0, 9.0]]));
        assert!(!ground.covers([[1.0, 4.5], [9.0, 4.5], [5.0, 4.5]]));
        assert!(ground.covers([[1.0, 1.0], [9.0, 1.0], [5.0, 1.0]]));
        assert!(ground.covers([[1.0, 1.0]; 3]));
        assert_eq!(ground.nearest([12.0, 5.0]), Some([10.0, 5.0]));
        assert_eq!(ground.nearest([2.0, 5.0]), Some([2.0, 5.0]));
        assert_eq!(Ground::from_rings(&[]).nearest([2.0, 5.0]), None);
    }

    #[test]
    fn rings_of_no_ground_are_left_out() {
        let line = vec![[0.0, 0.0], [1.0, 0.0]];
        assert!(Ground::from_rings(&[line, vec![]]).is_empty());
        assert!(Ground::from_rings(&[]).is_empty());
    }
}
