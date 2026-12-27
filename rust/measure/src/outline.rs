//! The rings round a mask's cells, simplified. The corners that are left depend on where a ring
//! starts and which way it runs, so both are as the Python's libraries had them: contourpy finds
//! the rings, shapely joins them one by one, and GEOS 3.14 simplifies them.

use std::collections::BTreeMap;

use crate::Mask;

/// x and y in halves of a cell: every corner of a ring is at whole ones, so that sums are exact.
type Place = [f64; 2];
type Edge = [Place; 2];
/// A ring of places, the last one the first again.
type Ring = Vec<Place>;

/// A ring that is made of fewer edges than this is no ground.
const LEAST_EDGES: usize = 3;

/// The ground of a mask as polygons, the largest first, each a ring round it and then those round
/// its holes. A corner lies half way between the centres of two cells beside each other; the centre
/// of the first cell is at 0, 0. Two cells that touch only at a corner are apart. No ring moves
/// more than `tolerance` halves of a cell, crosses another or leaves one on its other side.
pub(crate) fn outline(mask: &Mask, tolerance: f64) -> Vec<Vec<Ring>> {
    let polygons = nested(joined(edges_round(&mask.padded(1))));
    let left = polygons.iter().map(Vec::len);
    let lines = polygons.iter().flatten().cloned().map(Line::of).collect();
    let mut simplifier = Simplifier {
        tolerance,
        lines,
        output: Vec::new(),
    };
    for line in 0..simplifier.lines.len() {
        simplifier.simplify(line);
    }
    let mut rings = simplifier.lines.into_iter().map(Line::ring);
    let mut polygons = Vec::new();
    for count in left {
        polygons.push(rings.by_ref().take(count).collect());
    }
    polygons
}

/// The rings between the cells in and out, each from the place contourpy starts it at and with the
/// cells that are in on its left. No cell on the mask's edge may be in, and the cell after the
/// first, along and up, is the one at 0, 0.
fn edges_round(mask: &Mask) -> Vec<Ring> {
    // from each corner, as twice its row and column, the ring goes on to one other
    let mut onward = BTreeMap::new();
    for row in 0..mask.rows.saturating_sub(1) {
        for column in 0..mask.columns.saturating_sub(1) {
            // the four cells anticlockwise, and the middle of the side after each
            let is_in = [(0, 0), (0, 1), (1, 1), (1, 0)]
                .map(|(up, along)| mask.cells[(row + up) * mask.columns + column + along]);
            let sides = [(0, 1), (1, 2), (2, 1), (1, 0)]
                .map(|(up, along)| (2 * row + up, 2 * column + along));
            for k in 0..4 {
                if !is_in[k] || is_in[(k + 1) % 4] {
                    continue;
                }
                // back over the cells that are in, to the side where they begin
                let mut first = k;
                while is_in[(first + 3) % 4] {
                    first = (first + 3) % 4;
                }
                onward.insert(sides[k], sides[(first + 3) % 4]);
            }
        }
    }
    let place = |(row, column): (usize, usize)| [column as f64 - 2.0, row as f64 - 2.0];
    let mut rings = Vec::new();
    while let Some((start, mut next)) = onward.pop_first() {
        let mut ring = vec![place(start)];
        while next != start {
            ring.push(place(next));
            next = onward.remove(&next).expect("a ring round cells closes");
        }
        // contourpy starts in the same four cells, where the ring comes into them
        if area(&ring) > 0.0 {
            ring.rotate_right(1);
        }
        ring.push(ring[0]);
        rings.push(ring);
    }
    rings
}

/// The area within a ring, closed or not: over 0 when it runs anticlockwise.
pub(crate) fn area(ring: &[Place]) -> f64 {
    let next = ring.iter().cycle().skip(1);
    let twice: f64 = ring.iter().zip(next).map(|(a, b)| cross(*a, *b)).sum();
    twice / 2.0
}

fn cross(a: Place, b: Place) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

/// The rings as they come out of `ground = symmetric_difference(ground, ring)`, the largest ring
/// first. That join turns every ring to run with the ground on its right and starts it one place
/// further on, but only sets a ring beside the ground when their bounds are apart.
fn joined(mut rings: Vec<Ring>) -> Vec<Ring> {
    rings.sort_by(|a, b| area(b).abs().total_cmp(&area(a).abs()));
    let mut all: Option<Bounds> = None;
    let turned: Vec<bool> = rings
        .iter()
        .map(|ring| {
            let own = Bounds::of(ring);
            let is_beside = all.is_some_and(|all| !all.meets(&own));
            all = Some(all.map_or(own, |all| all.and(&own)));
            !is_beside
        })
        .collect();
    for (k, ring) in rings.iter_mut().enumerate() {
        let turns = turned[k..].iter().filter(|is| **is).count();
        if turns > 0 {
            ring.pop();
            let count = ring.len();
            ring.reverse();
            // the place it started at is the last now
            ring.rotate_left((count - 1 + turns) % count);
            ring.push(ring[0]);
        }
    }
    rings
}

/// Each ring round ground with those round its holes. The rings come the largest first.
fn nested(rings: Vec<Ring>) -> Vec<Vec<Ring>> {
    // per ring: its polygon, and whether it is round ground
    let mut places: Vec<(usize, bool)> = Vec::new();
    let mut polygons: Vec<Vec<Ring>> = Vec::new();
    for (k, ring) in rings.iter().enumerate() {
        // the smallest ring round it
        let about = (0..k)
            .rev()
            .find(|other| crossings(ring[0], &rings[*other]) % 2 == 1);
        match about.map(|other| places[other]) {
            Some((polygon, true)) => {
                polygons[polygon].push(ring.clone());
                places.push((polygon, false));
            }
            _ => {
                places.push((polygons.len(), true));
                polygons.push(vec![ring.clone()]);
            }
        }
    }
    polygons
}

#[derive(Clone, Copy)]
struct Bounds {
    low: Place,
    high: Place,
}

impl Bounds {
    fn of(places: &[Place]) -> Bounds {
        let first = Bounds {
            low: places[0],
            high: places[0],
        };
        let one = |at: &Place| Bounds {
            low: *at,
            high: *at,
        };
        places.iter().fold(first, |all, at| all.and(&one(at)))
    }

    fn and(&self, other: &Bounds) -> Bounds {
        Bounds {
            low: [0, 1].map(|k| self.low[k].min(other.low[k])),
            high: [0, 1].map(|k| self.high[k].max(other.high[k])),
        }
    }

    fn meets(&self, other: &Bounds) -> bool {
        (0..2).all(|k| self.low[k] <= other.high[k] && other.low[k] <= self.high[k])
    }
}

/// A ring as it is simplified.
struct Line {
    places: Ring,
    /// Per edge of `places`: whether no longer one stands for it.
    is_left: Vec<bool>,
    result: Vec<Edge>,
}

impl Line {
    fn of(places: Ring) -> Line {
        Line {
            is_left: vec![true; places.len() - 1],
            places,
            result: Vec::new(),
        }
    }

    fn ring(self) -> Ring {
        let first = self.result[0][0];
        std::iter::once(first)
            .chain(self.result.iter().map(|[_, to]| *to))
            .collect()
    }

    /// A place that is on the ring now and stays.
    fn place(&self) -> Place {
        self.result.first().map_or(self.places[1], |edge| edge[0])
    }
}

/// GEOS's TopologyPreservingSimplifier: Douglas and Peucker, but where a longer edge would cross
/// another, or pass to the other side of a ring, the places it stands for are split further.
struct Simplifier {
    tolerance: f64,
    lines: Vec<Line>,
    /// The longer edges put in so far.
    output: Vec<Edge>,
}

impl Simplifier {
    fn simplify(&mut self, line: usize) {
        let last = self.lines[line].places.len() - 1;
        self.section(line, 0, last, 1);
        self.start(line);
    }

    /// The places from `first` to `last`.
    fn section(&mut self, line: usize, first: usize, last: usize, depth: usize) {
        let places = &self.lines[line].places;
        let edge = [places[first], places[last]];
        if first + 1 == last {
            self.lines[line].result.push(edge);
            return;
        }
        let mut furthest = (first, -1.0);
        for (k, at) in places.iter().enumerate().take(last).skip(first + 1) {
            let away = distance(*at, edge);
            if away > furthest.1 {
                furthest = (k, away);
            }
        }
        // the ring has to have its least edges, should every other part of it become one
        let is_enough = self.lines[line].result.len() >= LEAST_EDGES || depth >= LEAST_EDGES;
        if is_enough && furthest.1 <= self.tolerance && self.is_clear(line, first, last, edge) {
            self.output.push(edge);
            let line = &mut self.lines[line];
            line.is_left[first..last].fill(false);
            line.result.push(edge);
            return;
        }
        self.section(line, first, furthest.0, depth + 1);
        self.section(line, furthest.0, last, depth + 1);
    }

    /// Takes out the place the ring starts at, where it may go.
    fn start(&mut self, line: usize) {
        let result = &self.lines[line].result;
        let (first, last) = (result[0], result[result.len() - 1]);
        let edge = [last[0], first[1]];
        if result.len() <= LEAST_EDGES || distance(first[0], edge) > self.tolerance {
            return;
        }
        let is_flat = turn(edge, first[0]) == 0.0;
        if !is_flat
            && (self.crosses_output(edge)
                || self.crosses_input(edge, None)
                || self.jumps(line, &[last[0], first[0], first[1]], edge))
        {
            return;
        }
        self.output
            .retain(|other| *other != first && *other != last);
        self.output.push(edge);
        let result = &mut self.lines[line].result;
        result.pop();
        result[0] = edge;
    }

    /// Whether the edge may stand for the places from `first` to `last`.
    fn is_clear(&self, line: usize, first: usize, last: usize, edge: Edge) -> bool {
        !self.crosses_output(edge)
            && !self.crosses_input(edge, Some((line, first, last)))
            && !self.jumps(line, &self.lines[line].places[first..=last], edge)
    }

    fn crosses_output(&self, edge: Edge) -> bool {
        self.output.iter().any(|other| crosses(*other, edge))
    }

    /// Whether the edge crosses one of the rings' own that is left, but for those between two places
    /// of a line.
    fn crosses_input(&self, edge: Edge, but: Option<(usize, usize, usize)>) -> bool {
        self.lines.iter().enumerate().any(|(k, line)| {
            let edges = line.places.array_windows::<2>().zip(&line.is_left);
            edges.enumerate().any(|(at, (other, is_left))| {
                let is_own = |(line, first, last)| k == line && (first..last).contains(&at);
                *is_left && !but.is_some_and(is_own) && crosses(*other, edge)
            })
        })
    }

    /// Whether another ring is on one side of the path and on the other of the edge.
    fn jumps(&self, line: usize, path: &[Place], edge: Edge) -> bool {
        let bounds = Bounds::of(path);
        let others = self.lines.iter().enumerate().filter(|(k, _)| *k != line);
        others.map(|(_, other)| other.place()).any(|at| {
            bounds.meets(&Bounds::of(&[at])) && crossings(at, path) % 2 != crossings(at, &edge) % 2
        })
    }
}

/// How often the path crosses the line from the place along +x.
fn crossings(at: Place, path: &[Place]) -> usize {
    let is_crossed = |edge: &&Edge| {
        let [a, b] = **edge;
        let turn = turn(**edge, at);
        a[1] > at[1] && b[1] <= at[1] && turn < 0.0 || b[1] > at[1] && a[1] <= at[1] && turn > 0.0
    };
    path.array_windows::<2>().filter(is_crossed).count()
}

/// Over 0 when the place is on the edge's left, 0 when it is in line with it.
fn turn([a, b]: Edge, at: Place) -> f64 {
    cross([b[0] - a[0], b[1] - a[1]], [at[0] - a[0], at[1] - a[1]])
}

/// Whether two edges are the same or meet anywhere but at an end of both.
fn crosses(one: Edge, other: Edge) -> bool {
    if !Bounds::of(&one).meets(&Bounds::of(&other)) {
        return false;
    }
    if one == other || one == [other[1], other[0]] {
        return true;
    }
    let [a, b] = other.map(|at| turn(one, at));
    let [c, d] = one.map(|at| turn(other, at));
    // an end of one within the other
    let within = |at: Place, edge: Edge, turn: f64| {
        turn == 0.0 && !edge.contains(&at) && Bounds::of(&edge).meets(&Bounds::of(&[at]))
    };
    a * b < 0.0 && c * d < 0.0
        || within(other[0], one, a)
        || within(other[1], one, b)
        || within(one[0], other, c)
        || within(one[1], other, d)
}

/// From a place to an edge, by the steps GEOS takes: of two as far, the same comes out further.
fn distance(at: Place, [a, b]: Edge) -> f64 {
    let along = [b[0] - a[0], b[1] - a[1]];
    let square = along[0] * along[0] + along[1] * along[1];
    let from = |place: Place| {
        let away = [at[0] - place[0], at[1] - place[1]];
        (away[0] * away[0] + away[1] * away[1]).sqrt()
    };
    if square == 0.0 {
        return from(a);
    }
    let share = ((at[0] - a[0]) * along[0] + (at[1] - a[1]) * along[1]) / square;
    if share <= 0.0 {
        from(a)
    } else if share >= 1.0 {
        from(b)
    } else {
        let aside = (a[1] - at[1]) * along[0] - (a[0] - at[0]) * along[1];
        (aside / square).abs() * square.sqrt()
    }
}
