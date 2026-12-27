//! Where each wall of a model stands by the points: the one line of points beside it, or none.
//!
//! A wall gives a narrow line of points at one distance, all along it and from its foot to its top. A
//! hedge, a tree, a roof and the floors behind glass give points too, but over a width or at a few
//! heights. So the rule counts places of the wall and not points: of a floor's edge there may be
//! more points than of the whole wall. Its numbers were set on 313 finished buildings of which
//! another reader had said where the walls stand (docs/dev/assayer.md).

use std::collections::{BTreeMap, BTreeSet};

use rstar::RTree;
use rstar::primitives::{GeomWithData, Line};

use crate::cloud::median;
use crate::errors::side_of;
use crate::{Cloud, Grid, Mask, Triangle, section};

/// A model is cut every so many metres of its height, and a wall is what the cuts have in common.
const LEVEL_M: f64 = 0.25;
/// A shorter wall has too few points across, and is a corner's or a bay's side.
const WALL_LEAST_M: f64 = 3.0;
/// As far before a wall the model has to be open. Behind a parapet or a second leaf it is not.
const FREE_M: f64 = 1.25;
/// Left out at a wall's foot and top: cars, steps, planting and terraces there, eaves and rails here.
const ENDS_UP_M: f64 = 1.0;
/// Left out at each end of a wall: the points of the wall round the corner.
const ENDS_ALONG_M: f64 = 0.5;
/// A line is looked for so far out and in: as far as points count about an outline
/// (`OUTLINE_REACH_M`). A wall further off has no line, and the note for that names the cause.
const REACH_M: f64 = 1.0;
/// Points are taken so much further, so that a line at the end of the reach is seen beside another.
const BEYOND_M: f64 = 0.4;
/// A line's width: the survey's own spread, about 5 cm each way, and a wall not quite straight.
const LINE_M: f64 = 0.2;
/// Between the places a line is tried at.
const TRY_M: f64 = 0.05;
/// The places of a wall that are counted: so long, and so high.
const PLACE_M: [f64; 2] = [1.0, 0.5];
/// The share of the places that a line has points in, in the wall's lower half and in its upper.
/// The floors behind glass and a rail are in one or two of a storey's six places, one above another.
const LEAST_SHARE: f64 = 1.0 / 3.0;
/// The fewest places of a line, and the fewest one over another: under 3 there are no two halves.
const LEAST_PLACES: usize = 6;
const LEAST_ROWS: i64 = 3;
/// A second line in over so much of the first one's places leaves open which is the wall. Clutter,
/// which is wide, is its own second line.
const SECOND_SHARE: f64 = 0.5;
/// As far from the first a line is another: not the width's own edge.
const SECOND_APART_M: f64 = 0.3;
/// The outermost points at the wall's top, in pieces so long: the roof's edge.
const EDGE_PIECE_M: f64 = 0.5;
/// A roof's edge no further in or out than this is drawn right, and the wall is in under it. Further
/// out it is another roof's, or a tree beside the wall's top.
const EDGE_RIGHT_M: f64 = 0.2;

/// A wall this far off is told: what a finished shape's walls are held to (pipeline/towers/README.md).
const OFF_M: f64 = 0.3;

/// Whether a wall is off, by the number as it is printed.
pub(crate) fn is_off(off: f64) -> bool {
    in_cm(off).abs() >= OFF_M
}

/// The number as it is printed.
pub(crate) fn in_cm(off: f64) -> f64 {
    (off * 100.0).round() / 100.0
}

/// What the points say of one wall of the model.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Reading {
    /// The wall's line, in metres from the model's, over 0 where the points stand outside.
    At(f64),
    /// Off, and further in than the model's, with the edge of the roof where the model has the wall.
    UnderEave(f64),
    Unseen(Unseen),
}

/// Why no line was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unseen {
    /// No wall of the model is long and high enough, with nothing before it.
    NoWall,
    /// The points are few, or spread, or in two lines about as full.
    NoLine,
}

/// A wall of the model: a plane upright face with nothing of the model before it.
#[derive(Debug, Clone, PartialEq)]
pub struct Wall {
    /// Which of `SIDES`.
    pub side: usize,
    /// Its ends where it is longest, the solid on the left.
    pub ends: [[f64; 2]; 2],
    pub from_z: f64,
    pub to_z: f64,
    pub area_m2: f64,
    /// Whether a neighbour stands before a third of it or more, as high as that part of it. One that
    /// is lower hides nothing of the wall.
    pub by_neighbour: bool,
    pub reading: Reading,
}

impl Wall {
    pub fn length(&self) -> f64 {
        let [[x0, y0], [x1, y1]] = self.ends;
        (x1 - x0).hypot(y1 - y0)
    }
}

/// A cut through a wall: from `low` to `high` along it, `out` from the frame's middle.
struct Row {
    level: usize,
    low: f64,
    high: f64,
    out: f64,
}

impl Row {
    fn long(&self) -> f64 {
        self.high - self.low
    }
}

/// A wall as it is put together, the lowest row first.
struct Face {
    way: [f64; 2],
    rows: Vec<Row>,
}

impl Face {
    fn along(&self) -> [f64; 2] {
        [-self.way[1], self.way[0]]
    }

    fn at(&self, row: &Row, along: f64, out: f64) -> [f64; 2] {
        let to = self.along();
        [0, 1].map(|k| to[k] * along + self.way[k] * (row.out + out))
    }

    fn levels(&self) -> [usize; 2] {
        [self.rows[0].level, self.rows[self.rows.len() - 1].level]
    }

    fn longest(&self) -> &Row {
        let longest = self
            .rows
            .iter()
            .max_by(|a, b| a.long().total_cmp(&b.long()));
        longest.expect("a wall has a row")
    }

    /// Whether the row is far enough from the wall's foot and its top.
    fn counts(&self, level: usize) -> bool {
        let [low, high] = self.levels();
        let ends = (ENDS_UP_M / LEVEL_M) as usize;
        level >= low + ends && level + ends <= high
    }

    fn area(&self) -> f64 {
        self.rows.iter().map(Row::long).sum::<f64>() * LEVEL_M
    }
}

fn height_of(level: usize) -> f64 {
    (level as f64 + 0.5) * LEVEL_M
}

fn dot(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

/// What was seen beside a wall.
#[derive(Default)]
struct Beside {
    /// The places of the wall that count, by row and then along.
    places: BTreeSet<(i64, i64)>,
    /// Each point's distance out and its place.
    points: Vec<(f64, (i64, i64))>,
    /// Pieces of its rows, and how many of them have nothing before them, or a neighbour's ground.
    pieces: usize,
    free: usize,
    by_neighbour: usize,
    /// The outermost point of each piece at the top.
    edge: BTreeMap<i64, f64>,
}

/// The walls of the model, the largest first.
pub fn walls(cloud: &Cloud, triangles: &[Triangle]) -> Vec<Wall> {
    let top = triangles.iter().flatten().map(|corner| corner[2]);
    let levels = (top.fold(0.0, f64::max) / LEVEL_M) as usize;
    let cuts: Vec<Vec<[[f64; 2]; 2]>> = (0..levels)
        .map(|level| section(triangles, height_of(level)))
        .collect();
    let mut faces = faces(&cuts);
    faces.retain(|face| {
        let is_high = face.rows.len() as f64 * LEVEL_M > 2.0 * ENDS_UP_M;
        is_high && face.longest().long() >= WALL_LEAST_M
    });

    let mut points = vec![Vec::new(); levels];
    for (i, [x, y, z]) in cloud.points.xyz.iter().copied().enumerate() {
        if cloud.kept[i] && !cloud.on_neighbours[i] && z >= 0.0 {
            let level = points.get_mut((z / LEVEL_M) as usize);
            level.into_iter().for_each(|level| level.push([x, y]));
        }
    }
    let mut by_level = vec![Vec::new(); levels];
    for (of, face) in faces.iter().enumerate() {
        for (row, Row { level, .. }) in face.rows.iter().enumerate() {
            by_level[*level].push((of, row));
        }
    }
    let mut beside: Vec<Beside> = faces.iter().map(|_| Beside::default()).collect();
    for (level, rows) in by_level.iter().enumerate() {
        if !rows.is_empty() {
            let cut = Cut::of(cloud, &cuts[level], &points[level]);
            cut.look(&faces, rows, &mut beside);
        }
    }

    let mut found: Vec<Wall> = faces
        .iter()
        .zip(beside)
        .filter(|(_, beside)| 2 * beside.free >= beside.pieces && beside.pieces > 0)
        .map(|(face, mut beside)| {
            let row = face.longest();
            let [low, high] = face.levels();
            beside.edge = edge_of(face, &points);
            Wall {
                side: side_of(face.way),
                ends: [row.low, row.high].map(|along| face.at(row, along, 0.0)),
                from_z: low as f64 * LEVEL_M,
                to_z: (high + 1) as f64 * LEVEL_M,
                area_m2: face.area(),
                by_neighbour: 3 * beside.by_neighbour >= beside.pieces,
                reading: beside.reading(),
            }
        })
        .collect();
    found.sort_by(|a, b| b.area_m2.total_cmp(&a.area_m2));
    found
}

/// The cuts' plane faces: rows of one plane over each other that have half their length in common.
fn faces(cuts: &[Vec<[[f64; 2]; 2]>]) -> Vec<Face> {
    // a segment's way out in degrees and how far out it is, in steps that no drawn number ends at
    const STEP_M: f64 = 0.1;
    const NUDGE: f64 = 0.0137;
    const SHORT_M: f64 = 0.02;
    const GAP_M: f64 = 0.05;
    type Plane = Vec<(usize, [f64; 2], [f64; 2], f64)>;
    let mut planes: BTreeMap<(i64, i64), Plane> = BTreeMap::new();
    for (level, cut) in cuts.iter().enumerate() {
        for [a, b] in cut {
            let [x, y] = [b[0] - a[0], b[1] - a[1]];
            let long = x.hypot(y);
            if long < SHORT_M {
                continue;
            }
            // the solid is on the left
            let way = [y / long, -x / long];
            let along = [-way[1], way[0]];
            let ends = [dot(along, *a), dot(along, *b)];
            let out = dot(way, *a);
            let degrees = way[1].atan2(way[0]).to_degrees() + NUDGE;
            let key = (
                (degrees.round() as i64).rem_euclid(360),
                (out / STEP_M + NUDGE).round() as i64,
            );
            planes.entry(key).or_default().push((level, way, ends, out));
        }
    }
    let mut done = Vec::new();
    for mut plane in planes.into_values() {
        plane.sort_by(|a, b| (a.0.cmp(&b.0)).then(a.2[0].total_cmp(&b.2[0])));
        let way = plane[0].1;
        let mut rows: Vec<Row> = Vec::new();
        for (level, _, [low, high], out) in plane {
            match rows.last_mut() {
                Some(row) if row.level == level && low <= row.high + GAP_M => {
                    row.high = row.high.max(high);
                }
                _ => rows.push(Row {
                    level,
                    low,
                    high,
                    out,
                }),
            }
        }
        let mut open: Vec<Face> = Vec::new();
        for row in rows {
            let goes_on = |face: &Face| {
                let under = &face.rows[face.rows.len() - 1];
                let common = under.high.min(row.high) - under.low.max(row.low);
                let longest = under.long().max(row.long());
                under.level + 1 == row.level && common > 0.5 * longest
            };
            match open.iter().position(goes_on) {
                Some(face) => open[face].rows.push(row),
                None => open.push(Face {
                    way,
                    rows: vec![row],
                }),
            }
        }
        done.append(&mut open);
    }
    done
}

/// A cut through the model and the points at its height.
struct Cut<'a> {
    grid: &'a Grid,
    neighbours: &'a Mask,
    /// The highest point over each cell.
    tops: &'a [f64],
    solid: Mask,
    /// The points near a wall, each with the segment of the cut that is nearest to it.
    near: Vec<([f64; 2], [[f64; 2]; 2])>,
}

impl<'a> Cut<'a> {
    fn of(cloud: &'a Cloud, cut: &[[[f64; 2]; 2]], points: &[[f64; 2]]) -> Cut<'a> {
        let grid = &cloud.grid;
        let far = (REACH_M + BEYOND_M + LINE_M).powi(2);
        let pieces = cut.iter().zip(0..);
        let pieces = pieces.map(|([a, b], place)| GeomWithData::new(Line::new(*a, *b), place));
        let tree: RTree<GeomWithData<Line<[f64; 2]>, u32>> = RTree::bulk_load(pieces.collect());
        // a point says something of the wall it is nearest to, and of no other
        let nearest = |at: &[f64; 2]| {
            let near = tree.locate_within_distance(*at, far);
            let near = near.map(|line| (rstar::PointDistance::distance_2(line, at), line.data));
            let near = near.min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
            near.map(|(_, place)| (*at, cut[place as usize]))
        };
        Cut {
            grid,
            neighbours: &cloud.neighbours,
            tops: &cloud.heights,
            solid: grid.wound(cut.iter().copied(), |turns| turns != 0),
            near: points.iter().filter_map(nearest).collect(),
        }
    }

    fn holds(&self, mask: &Mask, at: [f64; 2]) -> bool {
        self.grid.holds(at) && mask.cells[self.grid.index(at)]
    }

    /// Adds what the cut shows beside each of the rows.
    fn look(&self, faces: &[Face], rows: &[(usize, usize)], beside: &mut [Beside]) {
        // between the places before a wall that are looked at, and off its own line
        const STEP_M: f64 = 0.25;
        const OFF_M: f64 = 0.05;
        const SAME_M: f64 = 0.05;
        for (of, row) in rows {
            let (face, beside) = (&faces[*of], &mut beside[*of]);
            let row = &face.rows[*row];
            if !face.counts(row.level) {
                continue;
            }
            let up = (height_of(row.level) / PLACE_M[1]) as i64;
            let count = ((row.high - row.low) / STEP_M).ceil() as usize;
            let middle = |k: usize| row.low + (k as f64 + 0.5) * STEP_M;
            let is_free = |k: usize| {
                (0..(FREE_M / STEP_M) as usize)
                    .map(|far| face.at(row, middle(k), (far + 1) as f64 * STEP_M + OFF_M))
                    .all(|at| !self.holds(&self.solid, at))
            };
            let free: Vec<bool> = (0..count).map(is_free).collect();
            let [low, high] = [row.low + ENDS_ALONG_M, row.high - ENDS_ALONG_M];
            let place = |along: f64| (up, (along / PLACE_M[0]).floor() as i64);
            for (k, is_free) in free.iter().enumerate() {
                let is_theirs = |out| {
                    let at = face.at(row, middle(k), out);
                    let is_as_high = || self.tops[self.grid.index(at)] >= height_of(row.level);
                    self.holds(self.neighbours, at) && is_as_high()
                };
                beside.pieces += 1;
                beside.free += usize::from(*is_free);
                beside.by_neighbour += usize::from([0.5, 1.0].into_iter().any(is_theirs));
                if *is_free && low < middle(k) && middle(k) < high {
                    beside.places.insert(place(middle(k)));
                }
            }
            let to = face.along();
            for (at, wall) in &self.near {
                let (out, along) = (dot(face.way, *at) - row.out, dot(to, *at));
                let is_beside =
                    low < along && along < high && out.abs() < REACH_M + BEYOND_M + LINE_M;
                if !is_beside || !free[(((along - row.low) / STEP_M) as usize).min(count - 1)] {
                    continue;
                }
                let is_own = wall.iter().all(|end| {
                    (dot(face.way, *end) - row.out).abs() < SAME_M
                        && (row.low - SAME_M..=row.high + SAME_M).contains(&dot(to, *end))
                }) && dot(to, wall[1]) > dot(to, wall[0]);
                if is_own {
                    beside.points.push((out, place(along)));
                }
            }
        }
    }
}

/// The outermost point of each piece of the wall's last row, about its top.
fn edge_of(face: &Face, points: &[Vec<[f64; 2]>]) -> BTreeMap<i64, f64> {
    let row = &face.rows[face.rows.len() - 1];
    let to = face.along();
    let mut edge = BTreeMap::new();
    let levels = row.level.saturating_sub(1)..=row.level + 1;
    for at in levels.filter_map(|level| points.get(level)).flatten() {
        let (out, along) = (dot(face.way, *at) - row.out, dot(to, *at));
        if out.abs() < REACH_M && row.low + ENDS_ALONG_M < along && along < row.high - ENDS_ALONG_M
        {
            let piece = ((along - row.low) / EDGE_PIECE_M) as i64;
            let most = edge.entry(piece).or_insert(out);
            *most = out.max(*most);
        }
    }
    edge
}

impl Beside {
    fn reading(mut self) -> Reading {
        let rows = self.places.iter().map(|place| place.0);
        let (Some(low), Some(high)) = (rows.clone().min(), rows.max()) else {
            return Reading::Unseen(Unseen::NoWall);
        };
        if self.places.len() < LEAST_PLACES || high - low + 1 < LEAST_ROWS {
            return Reading::Unseen(Unseen::NoWall);
        }
        let half = (low + high + 1) / 2;
        let upper = self.places.iter().filter(|place| place.0 >= half).count();
        let least = [self.places.len() - upper, upper].map(|all| LEAST_SHARE * all as f64);

        self.points.sort_by(|a, b| a.0.total_cmp(&b.0));
        let steps = |far: f64| (far / TRY_M).round() as i64;
        let of_line = |k: i64| {
            let middle = k as f64 * TRY_M;
            let [from, to] = [-0.5, 0.5].map(|half| {
                let end = middle + half * LINE_M;
                self.points.partition_point(|point| point.0 < end)
            });
            &self.points[from..to]
        };
        let places = |k: i64| -> [usize; 2] {
            let seen: BTreeSet<_> = of_line(k).iter().map(|point| point.1).collect();
            let upper = seen.iter().filter(|place| place.0 >= half).count();
            [seen.len() - upper, upper]
        };
        let all = steps(REACH_M + BEYOND_M);
        let lines: Vec<(i64, [usize; 2])> = (-all..=all).map(|k| (k, places(k))).collect();
        let total = |[lower, upper]: [usize; 2]| lower + upper;
        let is_line = |(k, seen): &&(i64, [usize; 2])| {
            k.abs() <= steps(REACH_M)
                && total(*seen) >= LEAST_PLACES
                && (0..2).all(|half| seen[half] as f64 >= least[half])
        };
        // the fullest, of two as full the one with more points
        let fullest = lines
            .iter()
            .filter(is_line)
            .max_by_key(|(k, seen)| (total(*seen), of_line(*k).len()));
        let Some((best, seen)) = fullest else {
            return Reading::Unseen(Unseen::NoLine);
        };
        let is_second = |(k, other): &(i64, [usize; 2])| {
            (k - best).abs() >= steps(SECOND_APART_M)
                && total(*other) as f64 > SECOND_SHARE * total(*seen) as f64
        };
        if lines.iter().any(is_second) {
            return Reading::Unseen(Unseen::NoLine);
        }
        let line = of_line(*best).iter().map(|point| point.0).collect();
        let off = median(line).expect("a line has points");
        let edge = median(self.edge.into_values().collect());
        if off < 0.0 && is_off(off) && edge.is_some_and(|edge| edge.abs() < EDGE_RIGHT_M) {
            Reading::UnderEave(off)
        } else {
            Reading::At(off)
        }
    }
}
