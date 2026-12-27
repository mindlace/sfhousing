//! What the points say of a building's form: its plan by height, its flat roofs, the lines its walls
//! stand on and the angle they line up at.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use serde::Serialize;

use crate::cloud::{median, percentiles};
use crate::outline::area;
use crate::question::{are_near, has_points, refuse};
use crate::report::{line, rounded};
use crate::{BadQuestion, CELL_M, Cloud, Frame, Ground, Mask, Points, Site};

pub const LINE_BIN_M: f64 = 0.1;
/// Two lines nearer than this are one.
pub const LINE_APART_M: f64 = 0.6;
pub const LINE_HALF_WIDTH_M: f64 = 0.25;
pub const MOST_LINES: usize = 14;
/// A wall with a longer gap in its points is two.
pub const RUN_GAP_M: i64 = 4;
pub const RUN_LEAST_M: i64 = 2;
pub const LEAST_RING_M2: f64 = 15.0;
pub const ANGLE_SEARCH_DEG: f64 = 4.0;
pub const ANGLE_STEP_DEG: f64 = 0.1;
pub const ANGLE_POINTS: usize = 60_000;
pub const ANGLE_BIN_M: f64 = 0.2;

/// The bins across that the points on a line are counted over.
const LINE_BINS: usize = 4;
/// How far the edges of a plan that is told by its corners may move.
pub(crate) const PLAN_TOLERANCE_M: f64 = 0.35;
/// A profile in steps under this is refused: it would be too long to read.
const LEAST_STEP_M: f64 = 0.1;

/// What a first shape file starts from.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    /// The frame's turn, -45 to 45 degrees.
    pub angle: f64,
    pub top_m: f64,
    /// x0, y0, x1, y1 of the plan, in the frame turned by `angle`.
    pub bounds: [f64; 4],
}

/// A line that points gather on.
#[derive(Debug, Clone, PartialEq)]
pub struct WallLine {
    /// Where it stands across the walls sought.
    pub at: f64,
    /// The share of the points on it, %.
    pub share: f64,
    /// The stretches of it that hold points, from and to, in whole metres.
    pub runs: Vec<(i64, i64)>,
}

/// Which walls are asked for.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WallsAsked {
    pub z0: f64,
    pub z1: f64,
    /// Along axes turned from the frame's by this.
    pub turn_deg: f64,
    /// How far the outline's edges may move.
    pub tolerance_m: f64,
    /// Whether points well inside the outline count too.
    pub all: bool,
}

/// The first draft's frame, height and plan. The points and the site are in a frame turned 0
/// degrees: only its origin is settled yet. A building with no points has none.
pub fn draft(points: Arc<Points>, site: &Site) -> Result<Draft, BadQuestion> {
    let angle = best_angle(points.clone(), longest_side_angle(&site.footprint), site);
    let frame = turned(angle);
    let points = Points {
        xyz: points.xyz.iter().map(|at| in_frame(&frame, at)).collect(),
        noise: points.noise.clone(),
    };
    let ground = |ground: &Ground| ground.in_frame(&frame);
    let mut site = site.clone();
    site.footprint = ground(&site.footprint);
    for neighbour in &mut site.neighbours {
        neighbour.ground = ground(&neighbour.ground);
    }
    let cloud = Cloud::of(Arc::new(points), &site, &[]);
    has_points(&cloud)?;
    let plan = cloud.plan(f64::min(10.0, cloud.top / 2.0));
    let plan = cloud.grid.outline(&plan, PLAN_TOLERANCE_M);
    let bounds = plan.bounds().or(site.footprint.bounds());
    Ok(Draft {
        angle,
        top_m: rounded(cloud.top.max(0.0), 1),
        bounds: bounds.unwrap_or_default().map(|side| rounded(side, 1)),
    })
}

/// Axes turned anticlockwise by the angle.
fn turned(angle_deg: f64) -> Frame {
    Frame {
        origin: [0.0, 0.0],
        angle_deg,
    }
}

fn in_frame(frame: &Frame, [x, y, z]: &[f64; 3]) -> [f64; 3] {
    let [x, y] = frame.to_local([*x, *y]);
    [x, y, *z]
}

/// The bearing, in degrees, of the long side of the least rectangle about the footprint; 0 of none.
pub fn longest_side_angle(footprint: &Ground) -> f64 {
    let corners = footprint.least_rectangle();
    let sides = corners
        .array_windows::<2>()
        .map(|[a, b]| [b[0] - a[0], b[1] - a[1]]);
    let length = |side: &[f64; 2]| side[0].hypot(side[1]);
    let long = sides.reduce(|long, side| {
        if length(&side) > length(&long) {
            side
        } else {
            long
        }
    });
    long.map_or(0.0, |[x, y]| y.atan2(x).to_degrees())
}

/// The turn, -45 to 45 degrees, at which the wall points gather on the sharpest lines, looked for
/// about `start`. The points and the site are in a frame turned 0 degrees.
pub fn best_angle(points: Arc<Points>, start: f64, site: &Site) -> f64 {
    let cloud = Cloud::of(points, site, &[]);
    let walls: Vec<[f64; 2]> = cloud
        .points
        .xyz
        .iter()
        .enumerate()
        .filter(|(i, at)| cloud.inside[*i] && cloud.on_wall[*i] && at[2] > 4.0)
        .map(|(_, [x, y, _])| [*x, *y])
        .collect();
    let nth = (walls.len() / ANGLE_POINTS).max(1);
    let walls: Vec<[f64; 2]> = walls.into_iter().step_by(nth).collect();
    let furthest = walls
        .iter()
        .flatten()
        .fold(0.0, |most, along| along.abs().max(most));
    // whole metres, so the bins keep their place whatever the points
    let reach = (furthest * 1.5).ceil();
    let bins = Bins::over(-reach, reach + ANGLE_BIN_M, ANGLE_BIN_M);
    let sharpness = |angle: f64| -> f64 {
        let frame = turned(angle);
        let across: Vec<[f64; 2]> = walls.iter().map(|at| frame.to_local(*at)).collect();
        let squares = |k: usize| {
            let counts = bins.counts(across.iter().map(|at| at[k]));
            counts
                .iter()
                .map(|count| (*count as f64).powi(2))
                .sum::<f64>()
        };
        squares(0) + squares(1)
    };
    let mut best = (start, 0.0);
    let angles = Bins::over(-ANGLE_SEARCH_DEG, ANGLE_SEARCH_DEG + 0.01, ANGLE_STEP_DEG);
    for k in 0..angles.edges {
        let angle = start + angles.edge(k);
        let sharp = sharpness(angle);
        if sharp > best.1 {
            best = (angle, sharp);
        }
    }
    // a turn under 0 that rounds to it is 0
    rounded((best.0 + 45.0).rem_euclid(90.0) - 45.0, 1) + 0.0
}

/// Bins of one width, their edges as numpy's arange gives them.
struct Bins {
    first: f64,
    width: f64,
    edges: usize,
}

impl Bins {
    fn over(from: f64, to: f64, width: f64) -> Bins {
        Bins {
            first: from,
            width: from + width - from,
            edges: ((to - from) / width).ceil() as usize,
        }
    }

    fn edge(&self, k: usize) -> f64 {
        self.first + k as f64 * self.width
    }

    /// How many values each bin holds: from its first edge to just before its last, and the last
    /// bin's last edge too.
    fn counts(&self, values: impl Iterator<Item = f64>) -> Vec<usize> {
        let mut counts = vec![0; self.edges.saturating_sub(1)];
        let Some(last) = counts.len().checked_sub(1) else {
            return counts;
        };
        for value in values {
            if !(value >= self.first && value <= self.edge(last + 1)) {
                continue;
            }
            // the division can be off by a hair, to either side of an edge
            let mut bin = (((value - self.first) / self.width) as usize).min(last);
            if value < self.edge(bin) {
                bin -= 1;
            } else if bin < last && value >= self.edge(bin + 1) {
                bin += 1;
            }
            counts[bin] += 1;
        }
        counts
    }
}

/// Plan area and extents by height, steps, points outside the outline, flat roofs.
pub fn profile_text(
    bid: &str,
    angle_deg: f64,
    site: &Site,
    cloud: &Cloud,
    step_m: f64,
) -> Result<String, BadQuestion> {
    are_near("step", &[step_m])?;
    if step_m < LEAST_STEP_M {
        refuse(format_args!(
            "step {step_m} m: it has to be {LEAST_STEP_M} m or more"
        ))?;
    }
    has_points(cloud)?;
    let mut out = String::new();
    let footprint = &site.footprint;
    let [x0, y0, x1, y1] = footprint.bounds().unwrap_or_default();
    line(
        &mut out,
        format_args!(
            "{bid}  frame angle {angle_deg} deg, footprint {:.0} m2, x {}, y {}, top {:.1} m \
             (99.8% of cells)",
            footprint.area(),
            span([x0, x1]),
            span([y0, y1]),
            cloud.top
        ),
    );
    for neighbour in &site.neighbours {
        let away = neighbour.ground.away(footprint);
        let (bid, top) = (&neighbour.bid, neighbour.top_m);
        line(
            &mut out,
            format_args!("  neighbour {bid}: {away:.1} m away, drawn {top:.1} m tall"),
        );
    }
    plans(&mut out, cloud, footprint.area(), step_m);
    points_outside(&mut out, site, cloud);
    flat_roofs(&mut out, cloud, footprint.area());
    Ok(out)
}

fn span([low, high]: [f64; 2]) -> String {
    format!("{low:.1} to {high:.1}")
}

fn plans(out: &mut String, cloud: &Cloud, footprint_m2: f64, step_m: f64) {
    line(
        out,
        format_args!(
            "   z    area   x range          y range        (plan of the cells whose top is above z)"
        ),
    );
    let heights = Bins::over(1.5, cloud.top + 2.0, step_m);
    let mut last: Option<f64> = None;
    for z in (0..heights.edges).map(|k| heights.edge(k)) {
        let plan = cloud.plan(z);
        let area = ground_m2(plan.count());
        if area == 0.0 {
            break;
        }
        let [xs, ys] = extents(cloud, &plan);
        let is_step = last.is_some_and(|last| last - area > f64::max(12.0, 0.025 * footprint_m2));
        let step = if is_step { "  <- step" } else { "" };
        line(
            out,
            format_args!(
                "{z:6.1} {area:6.0}   {:6.1} {:6.1}   {:6.1} {:6.1}{step}",
                xs[0], xs[1], ys[0], ys[1]
            ),
        );
        last = Some(area);
    }
}

/// The parts under 2 m wide that no plan of a profile has, by the profile's heights: nothing where
/// there are none.
pub fn narrow_text(cloud: &Cloud, step_m: f64) -> String {
    let heights = Bins::over(1.5, cloud.top + 2.0, step_m);
    let heights = (0..heights.edges).map(|k| heights.edge(k));
    let narrow = heights.map(|z| (z, cloud.narrow_m2(z)));
    let told: Vec<String> = narrow
        .filter(|(_, area)| *area > 0.0)
        .map(|(z, area)| format!("{z:.1} m ({area:.0} m2)"))
        .collect();
    if told.is_empty() {
        return String::new();
    }
    format!(
        "  parts under 2 m wide, a wall, a fin or a rail, are in no area above; what reaches z of \
         them: {}\n",
        told.join(", ")
    )
}

fn ground_m2(cells: usize) -> f64 {
    cells as f64 * CELL_M * CELL_M
}

/// From where to where a plan's cells run along x and along y, a few stray ones aside.
fn extents(cloud: &Cloud, plan: &Mask) -> [[f64; 2]; 2] {
    let cells = || (0..plan.cells.len()).filter(|cell| plan.cells[*cell]);
    let along = |start: f64, of: fn(usize, usize) -> usize| {
        let steps: Vec<f64> = cells().map(|cell| of(cell, plan.columns) as f64).collect();
        let [low, high] = percentiles(steps, [0.5, 99.5]).unwrap_or_default();
        [start + low * CELL_M, start + (high + 1.0) * CELL_M]
    };
    [
        along(cloud.grid.x0, |cell, columns| cell % columns),
        along(cloud.grid.y0, |cell, columns| cell / columns),
    ]
}

/// Says so when tall points stand past the outline: a crane, a tree or a wrong footprint.
fn points_outside(out: &mut String, site: &Site, cloud: &Cloud) {
    let others = site
        .neighbours
        .iter()
        .map(|neighbour| neighbour.ground.buffer(1.0))
        .fold(Ground::from_rings(&[]), |all, ground| all.union(&ground));
    let (mut reach, mut others) = (Tiles::of(&cloud.reach), Tiles::of(&others));
    let mut inside = 0;
    let mut outside: Vec<[f64; 3]> = Vec::new();
    for at in cloud.points.xyz.iter().filter(|at| at[2] > 12.0) {
        let place = [at[0], at[1]];
        let away = reach.away(place);
        if away == 0.0 {
            inside += 1;
        } else if away > 0.5 && away < 5.0 && others.away(place) > 0.0 {
            outside.push(*at);
        }
    }
    let share = outside.len() as f64 / f64::max(1.0, f64::from(inside));
    if share <= 0.02 {
        return;
    }
    let [x, y, z] = [0, 1, 2].map(|k| {
        let along: Vec<f64> = outside.iter().map(|at| at[k]).collect();
        span(percentiles(along, [2.0, 98.0]).unwrap_or_default())
    });
    line(
        out,
        format_args!(
            "  note: {:.0}% as many points above 12 m stand up to 5 m past the outline as inside \
             it, and in no neighbour: x {x}, y {y}, z {z}. Trees and cranes, or the footprint is \
             wrong: look at the slices",
            100.0 * share
        ),
    );
}

/// The distances of millions of places to a ground. What a square metre has in common is worked out
/// once: well on the ground, or too far from it to matter.
struct Tiles<'a> {
    ground: &'a Ground,
    known: HashMap<(i64, i64), Tile>,
}

#[derive(Clone, Copy)]
enum Tile {
    On,
    Far,
    Near,
}

impl Tiles<'_> {
    /// Past this a place is only told to be far.
    const FAR_M: f64 = 5.0;

    fn of(ground: &Ground) -> Tiles<'_> {
        Tiles {
            ground,
            known: HashMap::new(),
        }
    }

    /// Metres from the place to the ground: 0 on it, infinite over `FAR_M`.
    fn away(&mut self, at: [f64; 2]) -> f64 {
        let [column, row] = at.map(|along| along.floor() as i64);
        let ground = self.ground;
        let tile = self.known.entry((column, row)).or_insert_with(|| {
            // the middle, and a little over how far from it the tile's corners are
            let middle = [column, row].map(|step| step as f64 + 0.5);
            let corner = 0.71;
            if ground.distance(middle) > Tiles::FAR_M + corner {
                Tile::Far
            } else if ground.contains(middle) && ground.edge_distance(middle) > corner {
                Tile::On
            } else {
                Tile::Near
            }
        });
        match tile {
            Tile::On => 0.0,
            Tile::Far => f64::INFINITY,
            Tile::Near => ground.distance(at),
        }
    }
}

/// The heights that much of the building's roof lies at.
fn flat_roofs(out: &mut String, cloud: &Cloud, footprint_m2: f64) {
    let own = cloud.heights.iter().zip(&cloud.mask.cells);
    let tops = own
        .filter(|(top, own)| **own && **top > 2.0)
        .map(|(top, _)| *top);
    let bins = Bins::over(0.0, cloud.top + 20.0, 0.5);
    let wide: Vec<String> = bins
        .counts(tops)
        .into_iter()
        .enumerate()
        .map(|(k, count)| (bins.edge(k) + 0.25, ground_m2(count)))
        .filter(|(_, area)| *area > f64::max(8.0, 0.012 * footprint_m2))
        .map(|(z, area)| format!("{z:.1} m ({area:.0} m2)"))
        .collect();
    line(
        out,
        format_args!("  roof heights holding the most area: {}", wide.join(", ")),
    );
}

/// The lines points gather on, by where they stand. `across` is each point's coordinate across the
/// walls sought, `along` the one along them.
pub fn wall_lines(across: &[f64], along: &[f64]) -> Vec<WallLine> {
    let least = across.iter().copied().fold(f64::INFINITY, f64::min);
    let most = across.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    if across.is_empty() {
        return Vec::new();
    }
    let bins = Bins::over(least - 1.0, most + 1.0, LINE_BIN_M);
    let counts = bins.counts(across.iter().copied());
    // a line's points: those of its bin, the two before it and the one after
    let gathered: Vec<usize> = (0..counts.len())
        .map(|k| {
            let first = k.saturating_sub(LINE_BINS / 2);
            counts[first..counts.len().min(k + LINE_BINS / 2)]
                .iter()
                .sum()
        })
        .collect();
    let mut order: Vec<usize> = (0..gathered.len()).collect();
    most_first(&gathered, &mut order);
    let mut found: Vec<WallLine> = Vec::new();
    for k in order {
        let few = f64::max(25.0, 0.006 * across.len() as f64);
        if (gathered[k] as f64) < few || found.len() == MOST_LINES {
            break;
        }
        let at = bins.edge(k) + LINE_BIN_M / 2.0;
        if found.iter().any(|line| (at - line.at).abs() < LINE_APART_M) {
            continue;
        }
        let is_on = |(across, _): &(&f64, &f64)| (*across - at).abs() < LINE_HALF_WIDTH_M;
        let (on, along): (Vec<f64>, Vec<f64>) = across.iter().zip(along).filter(is_on).unzip();
        let runs = runs(&along);
        let share = 100.0 * on.len() as f64 / across.len() as f64;
        if let (Some(at), false) = (median(on), runs.is_empty()) {
            found.push(WallLine { at, share, runs });
        }
    }
    found.sort_by(|a, b| a.at.total_cmp(&b.at));
    found
}

/// Puts the bins with the most points first. Of bins with as many the first one taken is the line's,
/// and takes in what is near it, so the order of those matters too: this is numpy's quicksort, step
/// by step, with which the Python's lines were found.
fn most_first(gathered: &[usize], order: &mut [usize]) {
    const FEW: usize = 16;
    let is_before = |a: usize, b: usize| gathered[a] > gathered[b];
    let last = order.len().saturating_sub(1);
    if order.len() <= FEW {
        for k in 1..order.len() {
            let bin = order[k];
            let mut at = k;
            while at > 0 && is_before(bin, order[at - 1]) {
                order[at] = order[at - 1];
                at -= 1;
            }
            order[at] = bin;
        }
        return;
    }
    let middle = last / 2;
    for (a, b) in [(middle, 0), (last, middle), (middle, 0)] {
        if is_before(order[a], order[b]) {
            order.swap(a, b);
        }
    }
    let pivot = order[middle];
    order.swap(middle, last - 1);
    let (mut low, mut high) = (0, last - 1);
    loop {
        low += 1;
        while is_before(order[low], pivot) {
            low += 1;
        }
        high -= 1;
        while is_before(pivot, order[high]) {
            high -= 1;
        }
        if low >= high {
            break;
        }
        order.swap(low, high);
    }
    order.swap(low, last - 1);
    let (before, after) = order.split_at_mut(low);
    most_first(gathered, before);
    most_first(gathered, &mut after[1..]);
}

/// The stretches of a line that hold points, in whole metres.
fn runs(along: &[f64]) -> Vec<(i64, i64)> {
    let mut metres = BTreeMap::new();
    for along in along {
        *metres.entry(along.floor() as i64).or_insert(0) += 1;
    }
    let mut runs: Vec<(i64, i64)> = Vec::new();
    for (metre, _) in metres.into_iter().filter(|(_, count)| *count >= 2) {
        match runs.last_mut() {
            Some((_, last)) if metre - *last <= RUN_GAP_M => *last = metre,
            _ => runs.push((metre, metre)),
        }
    }
    runs.retain(|(first, last)| last - first >= RUN_LEAST_M);
    runs.into_iter()
        .map(|(first, last)| (first, last + 1))
        .collect()
}

/// The straight walls between two heights, along the frame's axes or axes turned from them, and the
/// outline half way between.
pub fn walls_text(cloud: &Cloud, asked: &WallsAsked) -> Result<String, BadQuestion> {
    let WallsAsked {
        z0,
        z1,
        turn_deg,
        tolerance_m,
        all,
    } = *asked;
    are_near("z0", &[z0])?;
    are_near("z1", &[z1])?;
    are_near("turn", &[turn_deg])?;
    are_near("tolerance", &[tolerance_m])?;
    if z0 > z1 {
        refuse(format_args!("z0 {z0} is above z1 {z1}"))?;
    }
    if tolerance_m < 0.0 {
        refuse(format_args!(
            "tolerance {tolerance_m} m: it has to be 0 or more"
        ))?;
    }
    has_points(cloud)?;
    let middle = (z0 + z1) / 2.0;
    let plan = cloud.plan(middle);
    let is_by_edge = by_edge(&plan);
    let frame = turned(turn_deg);
    let (across_x, across_y): (Vec<f64>, Vec<f64>) = cloud
        .points
        .xyz
        .iter()
        .enumerate()
        .filter(|(i, at)| {
            is_in_band(cloud, asked, *i, at)
                && (all || is_by_edge(cloud.grid.index([at[0], at[1]])))
        })
        .map(|(_, [x, y, _])| frame.to_local([*x, *y]).into())
        .unzip();
    let mut out = String::new();
    line(
        &mut out,
        format_args!(
            "z {} to {}: {} wall points. Lines they gather on (position, share of the band's \
             points, extent along the wall):",
            general(z0),
            general(z1),
            across_x.len()
        ),
    );
    let turn = if turn_deg == 0.0 {
        String::new()
    } else {
        format!(" (turned {})", general(turn_deg))
    };
    for (name, other, across, along) in [
        ("x", "y", &across_x, &across_y),
        ("y", "x", &across_y, &across_x),
    ] {
        for WallLine { at, share, runs } in wall_lines(across, along) {
            let runs: Vec<String> = runs.iter().map(|(a, b)| format!("{a}..{b}")).collect();
            let runs = runs.join(", ");
            line(
                &mut out,
                format_args!("  {name}{turn} = {at:6.1}  {share:4.1}%  {other} {runs}"),
            );
        }
    }
    line(
        &mut out,
        format_args!(
            "LiDAR plan at z {}, simplified to {} m, in the frame:",
            general(middle),
            general(tolerance_m)
        ),
    );
    for polygon in cloud.grid.outline(&plan, tolerance_m).polygons() {
        if polygon.area() < LEAST_RING_M2 {
            continue;
        }
        let [round, holes @ ..] = &polygon.rings()[..] else {
            continue;
        };
        line(
            &mut out,
            format_args!(
                "  outline {:.0} m2 {:?}",
                polygon.area(),
                corners(round, true)
            ),
        );
        for hole in holes.iter().filter(|hole| area(hole).abs() > LEAST_RING_M2) {
            line(&mut out, format_args!("  hole {:?}", corners(hole, false)));
        }
    }
    Ok(out)
}

/// Whether a cell is by a plan's edge: 1.25 m out to 2.25 m in.
fn by_edge(plan: &Mask) -> impl Fn(usize) -> bool {
    let (outer, inner) = (plan.grown(5), plan.shrunk(9));
    move |cell| outer.cells[cell] && !inner.cells[cell]
}

/// Whether the point is on a wall of the building between the two heights.
fn is_in_band(cloud: &Cloud, asked: &WallsAsked, i: usize, at: &[f64; 3]) -> bool {
    cloud.counted(i) && cloud.on_wall[i] && (asked.z0..=asked.z1).contains(&at[2])
}

/// What `walls_text` leaves out, a line each: nothing where it left out nothing.
pub fn walls_left_out(cloud: &Cloud, asked: &WallsAsked) -> String {
    let mut out = String::new();
    let middle = (asked.z0 + asked.z1) / 2.0;
    let plan = cloud.plan(middle);
    let is_by_edge = by_edge(&plan);
    let (mut in_band, mut by_plan) = (0, 0);
    for (i, at) in cloud.points.xyz.iter().enumerate() {
        if is_in_band(cloud, asked, i, at) {
            in_band += 1;
            by_plan += usize::from(is_by_edge(cloud.grid.index([at[0], at[1]])));
        }
    }
    if !asked.all && by_plan == 0 && in_band > 0 {
        line(
            &mut out,
            format_args!(
                "no wall point is by the plan's edge, but {in_band} are between the two heights: \
                 --all takes them"
            ),
        );
    }
    let at = general(middle);
    let narrow = cloud.narrow_m2(middle);
    if narrow > 0.0 {
        let all = if asked.all {
            ""
        } else {
            ": --all takes their points too"
        };
        line(
            &mut out,
            format_args!(
                "left out of the plan: {narrow:.0} m2 of parts under 2 m wide that reach z {at}{all}"
            ),
        );
    }
    let outlines = cloud.grid.outline(&plan, asked.tolerance_m);
    let areas = outlines.polygons().map(|one| one.area());
    let small: Vec<f64> = areas.filter(|area| *area < LEAST_RING_M2).collect();
    if !small.is_empty() {
        line(
            &mut out,
            format_args!(
                "not listed: {} under {LEAST_RING_M2:.0} m2, {:.0} m2 in all: ask section {at} \
                 gives their corners",
                counted(small.len(), "outline"),
                small.iter().sum::<f64>()
            ),
        );
    }
    out
}

fn counted(count: usize, what: &str) -> String {
    let more = if count == 1 { "" } else { "s" };
    format!("{count} {what}{more}")
}

/// The ring's corners to 0.1 m, each once, from where it starts and the way round that is asked.
pub(crate) fn corners(ring: &[[f64; 2]], anticlockwise: bool) -> Vec<[f64; 2]> {
    let mut corners: Vec<[f64; 2]> = ring[1..]
        .iter()
        .map(|at| at.map(|along| rounded(along, 1)))
        .collect();
    // the start is the last now, and the first once turned round
    if (area(ring) > 0.0) == anticlockwise {
        corners.rotate_right(1);
    } else {
        corners.reverse();
    }
    corners
}

/// The number to six digits and no 0 at its end, as Python's `g` writes it.
fn general(number: f64) -> String {
    const DIGITS: i32 = 6;
    let written = format!("{number:.5e}");
    let (digits, power) = written.split_once('e').expect("a number written with an e");
    let power: i32 = power.parse().expect("a whole power of ten");
    let short = |text: &str| {
        let text = if text.contains('.') {
            text.trim_end_matches('0').trim_end_matches('.')
        } else {
            text
        };
        text.to_owned()
    };
    if !(-4..DIGITS).contains(&power) {
        let sign = if power < 0 { '-' } else { '+' };
        return format!("{}e{sign}{:02}", short(digits), power.abs());
    }
    let after = (DIGITS - 1 - power) as usize;
    short(&format!("{number:.after$}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_number_is_written_as_python_writes_it() {
        // f'{n:g}'
        let written = [
            (0.0, "0"),
            (9.80386123, "9.80386"),
            (19.6, "19.6"),
            (100.0, "100"),
            (-3.3345, "-3.3345"),
            (123456.7, "123457"),
            (999999.6, "1e+06"),
            (0.0001, "0.0001"),
            (0.00001234, "1.234e-05"),
        ];
        for (number, text) in written {
            assert_eq!(general(number), text);
        }
    }

    #[test]
    fn a_value_on_an_edge_is_in_the_bin_after_it() {
        let bins = Bins::over(0.0, 1.05, 0.25);
        assert_eq!(bins.edges, 5);
        let counts = bins.counts([-0.1, 0.0, 0.2, 0.25, 0.75, 1.0, 1.1].into_iter());
        assert_eq!(counts, [2, 1, 0, 2]);
        // 0.3 is under three times 0.1
        let bins = Bins::over(0.0, 0.45, 0.1);
        assert_eq!(bins.counts([0.1, 0.3].into_iter()), [0, 1, 1, 0]);
        assert!(
            Bins::over(0.0, 0.0, 0.1)
                .counts([0.0].into_iter())
                .is_empty()
        );
    }

    #[test]
    fn bins_with_as_many_points_come_in_numpys_order() {
        // np.argsort(-np.array([(k * 7) % 5 for k in range(40)]))
        let gathered: Vec<usize> = (0..40).map(|k| (k * 7) % 5).collect();
        let mut order: Vec<usize> = (0..40).collect();
        most_first(&gathered, &mut order);
        let numpys = [
            37, 2, 32, 27, 7, 22, 17, 12, 19, 34, 29, 24, 14, 39, 4, 9, 11, 1, 36, 31, 6, 26, 16,
            21, 23, 8, 13, 38, 28, 18, 33, 3, 20, 15, 35, 30, 5, 25, 10, 0,
        ];
        assert_eq!(order, numpys);
        most_first(&[], &mut []);
    }

    #[test]
    fn a_run_ends_where_four_metres_hold_no_two_points() {
        let twice = |metres: &[i64]| -> Vec<f64> {
            metres
                .iter()
                .flat_map(|m| [*m as f64 + 0.2, *m as f64 + 0.7])
                .collect()
        };
        assert_eq!(runs(&twice(&[-3, -2, -1, 3, 8, 9])), [(-3, 4)]);
        assert_eq!(runs(&twice(&[-3, -2, -1, 4, 5, 6])), [(-3, 0), (4, 7)]);
        assert_eq!(runs(&[0.5, 1.5, 2.5]), []);
    }

    #[test]
    fn a_tile_tells_what_the_ground_does() {
        let ground = Ground::from_rings(&[vec![[0.3, 0.2], [9.1, 0.4], [8.0, 7.7], [1.5, 6.0]]]);
        let mut tiles = Tiles::of(&ground);
        for k in 0..4000 {
            let at = [
                f64::from(k % 80) * 0.31 - 8.0,
                f64::from(k / 80) * 0.43 - 8.0,
            ];
            let (told, away) = (tiles.away(at), ground.distance(at));
            assert!(
                told == away || told.is_infinite() && away > 5.0,
                "{at:?}: {told}, {away}"
            );
        }
    }

    #[test]
    fn corners_start_where_the_ring_does_whichever_way_it_runs() {
        let ring = [[0.0, 0.0], [4.04, 0.0], [4.0, 3.0], [0.0, 0.0]];
        assert_eq!(corners(&ring, true), [[0.0, 0.0], [4.0, 0.0], [4.0, 3.0]]);
        assert_eq!(corners(&ring, false), [[0.0, 0.0], [4.0, 3.0], [4.0, 0.0]]);
    }
}
