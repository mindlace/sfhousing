use geo::algorithm::buffer::{Buffer, BufferStyle, LineJoin};
use geo::{
    Area, BooleanOps, BoundingRect, Distance, Euclidean, Intersects, LineString, MultiPolygon,
    Point, Polygon,
};

/// The longest step of a buffer's round corner, over its radius: a corner 12 m out is at most 4 mm
/// short of the true distance.
const CORNER_STEP: f64 = 0.05;

/// Ground as polygons, made from rings read even-odd: a ring inside another is a hole in it.
#[derive(Debug, Clone, PartialEq)]
pub struct Ground(MultiPolygon<f64>);

impl Ground {
    /// The rings may be closed or open, wound either way, and may cross themselves.
    pub fn from_rings(rings: &[Vec<[f64; 2]>]) -> Ground {
        let polygons = rings
            .iter()
            .filter(|ring| ring.len() >= 3)
            .map(|ring| Polygon::new(LineString::from(ring.clone()), vec![]))
            .collect();
        // one ring a polygon, joined with nothing by the even-odd rule
        Ground(MultiPolygon(polygons).union(&nothing()))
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

    /// The ground and all within `metres` of it, its corners round.
    pub fn buffer(&self, metres: f64) -> Ground {
        let style = BufferStyle::new(metres).line_join(LineJoin::Round(CORNER_STEP));
        Ground(self.0.buffer_with_style(style))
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
    fn rings_of_no_ground_are_left_out() {
        let line = vec![[0.0, 0.0], [1.0, 0.0]];
        assert!(Ground::from_rings(&[line, vec![]]).is_empty());
        assert!(Ground::from_rings(&[]).is_empty());
    }
}
