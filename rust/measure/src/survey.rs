//! Questions to the points: what agents wrote Python of their own for.

use serde::Deserialize;
use serde_json::{Value, json};

use crate::cloud::percentiles;
use crate::outline::area;
use crate::profile::{PLAN_TOLERANCE_M, corners};
use crate::question::{are_near, is_over_none, refuse};
use crate::report::rounded;
use crate::{BadQuestion, CELL_M, Cloud, Mask};

/// All of it in the building's frame, in metres.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Question {
    /// The points at most `within` to either side of the line, and beside it, not past its ends.
    /// Without `z` the ground and the roof are among them.
    Near {
        from: [f64; 2],
        to: [f64; 2],
        /// Only the points between these heights.
        z: Option<[f64; 2]>,
        within: f64,
    },
    Box {
        low: [f64; 3],
        high: [f64; 3],
    },
    Height {
        at: [f64; 2],
        radius: f64,
    },
    /// The plan at a height, from the cells whose highest point reaches it, and how many points are
    /// at most `half` over or under it. It is no cut: a canopy is in every section under it.
    Section {
        z: f64,
        half: f64,
    },
}

/// What the points say of the building, and that they are the survey's.
///
/// The numbers rest on `count` points. Those over a neighbour's ground, as it is drawn, are left
/// out, and `onNeighbours` says how many they are; a point past the footprint on nobody's ground is
/// in. Strays and noise are in no number, but near and box tell under `straysLeftOut` how many
/// strays are where they were asked, over a neighbour's ground too. `neighboursHighest` is the
/// highest of those left out: where a height told comes near it, the point may be a neighbour's
/// whose outline is drawn a little off.
/// Only points in `lookedAt` (x0, y0, x1, y1) are looked at, and `reachesPastLookedAt` says that the
/// question asks for more. Places are to 1 cm, a section's corners to 0.1 m, and what no point tells
/// is null.
///
/// A section looks at the building's plan and a metre about it. It gives that plan twice: from the
/// cells that hold a point themselves, and filled, where an empty cell has the height of a point
/// within 1 m. `cutOffShare` is the share of the filled plan's outline that lies at the end of what is
/// looked at with no point past it to show that the building ends there: such an edge is no wall.
/// Neither plan has the parts under 2 m wide; `narrowLeftOut` is their square metres.
///
/// `asked` says the question back, a box by its axes: numbers given in another order than they were
/// meant in are seen there.
pub fn answer(cloud: &Cloud, question: &Question) -> Result<Value, BadQuestion> {
    let mut found = match question {
        Question::Near {
            from,
            to,
            z,
            within,
        } => near(cloud, *from, *to, *z, *within),
        Question::Box { low, high } => in_box(cloud, *low, *high),
        Question::Height { at, radius } => height(cloud, *at, *radius),
        Question::Section { z, half } => section(cloud, *z, *half),
    }?;
    found["asked"] = said_back(question);
    Ok(found)
}

fn said_back(question: &Question) -> Value {
    match question {
        Question::Near {
            from,
            to,
            z,
            within,
        } => json!({ "from": from, "to": to, "z": z, "within": within }),
        Question::Box { low, high } => {
            let [x, y, z] = [0, 1, 2].map(|k| [low[k], high[k]]);
            json!({ "x": x, "y": y, "z": z })
        }
        Question::Height { at, radius } => json!({ "at": at, "radius": radius }),
        Question::Section { z, half } => json!({ "z": z, "half": half }),
    }
}

/// What `place` makes of the points it takes: first of the building's and those on nobody's ground,
/// then of those on a neighbour's.
fn taken<'a, T>(cloud: &'a Cloud, place: impl Fn(&'a [f64; 3]) -> Option<T>) -> (Vec<T>, Vec<T>) {
    let (mut own, mut others) = (Vec::new(), Vec::new());
    let flags = cloud.kept.iter().zip(&cloud.on_neighbours);
    for (at, (kept, on_neighbours)) in cloud.points.xyz.iter().zip(flags) {
        if *kept && let Some(found) = place(at) {
            let list = if *on_neighbours {
                &mut others
            } else {
                &mut own
            };
            list.push(found);
        }
    }
    (own, others)
}

/// How many strays are where `is_there` holds.
fn strays_at(cloud: &Cloud, is_there: impl Fn(&[f64; 3]) -> bool) -> usize {
    // a point past the grid is not kept either, and no stray: it is not looked at
    let is_stray = |at: &[f64; 3], kept: bool| !kept && cloud.grid.holds([at[0], at[1]]);
    let points = cloud.points.xyz.iter().zip(&cloud.kept);
    let strays = points.filter(|(at, kept)| is_stray(at, **kept) && is_there(at));
    strays.count()
}

/// What was looked at, and whether one of the places is past it.
fn looked_at(cloud: &Cloud, places: &[[f64; 2]]) -> ([f64; 4], bool) {
    let grid = &cloud.grid;
    let [x0, y0] = [grid.x0, grid.y0];
    let x1 = x0 + grid.columns as f64 * CELL_M;
    let y1 = y0 + grid.rows as f64 * CELL_M;
    let is_past = |[x, y]: &[f64; 2]| *x < x0 || *x > x1 || *y < y0 || *y > y1;
    ([x0, y0, x1, y1].map(told), places.iter().any(is_past))
}

/// To 1 cm, as the survey's heights are; never -0.
fn told(number: f64) -> f64 {
    rounded(number, 2) + 0.0
}

/// The least and the most; null of nothing.
fn range(values: impl Iterator<Item = f64>) -> Value {
    let ends = values.fold(None, |ends: Option<[f64; 2]>, value| {
        let [low, high] = ends.unwrap_or([value; 2]);
        Some([low.min(value), high.max(value)])
    });
    json!(ends.map(|ends| ends.map(told)))
}

/// Null of nothing.
fn highest(heights: impl Iterator<Item = f64>) -> Value {
    json!(heights.reduce(f64::max).map(told))
}

/// The values so many percent are at most; null of nothing.
fn at_shares<const N: usize>(values: Vec<f64>, shares: [f64; N]) -> [Value; N] {
    match percentiles(values, shares) {
        Some(values) => values.map(|value| json!(told(value))),
        None => [const { Value::Null }; N],
    }
}

fn near(
    cloud: &Cloud,
    from: [f64; 2],
    to: [f64; 2],
    z: Option<[f64; 2]>,
    within: f64,
) -> Result<Value, BadQuestion> {
    are_near("from", &from)?;
    are_near("to", &to)?;
    is_over_none("within", within)?;
    if let Some([low, high]) = z {
        are_near("z", &[low, high])?;
        if low > high {
            refuse(format_args!("z {low} is above z {high}"))?;
        }
    }
    let [x, y] = [to[0] - from[0], to[1] - from[1]];
    let length = x.hypot(y);
    if length == 0.0 {
        refuse("from and to are the same place: a line needs two")?;
    }
    let (x, y) = (x / length, y / length);
    let [low, high] = z.unwrap_or([f64::NEG_INFINITY, f64::INFINITY]);
    // along the line, to its left, and up
    let place = |at: &[f64; 3]| {
        let away = [at[0] - from[0], at[1] - from[1]];
        let along = away[0] * x + away[1] * y;
        let left = away[1] * x - away[0] * y;
        let is_near = (low..=high).contains(&at[2])
            && (0.0..=length).contains(&along)
            && left.abs() <= within;
        is_near.then_some([along, left, at[2]])
    };
    let (by_line, others) = taken(cloud, place);
    let corners =
        [from, to].map(|[px, py]| [-within, within].map(|left| [px - left * y, py + left * x]));
    let (looked_at, is_past) = looked_at(cloud, corners.as_flattened());
    let neighbours_highest = highest(others.iter().map(|at| at[2]));
    let left = by_line.iter().map(|at| at[1]).collect();
    let [p10, median, p90] = at_shares(left, [10.0, 50.0, 90.0]);
    let offset = (!by_line.is_empty()).then(|| json!({ "median": median, "p10": p10, "p90": p90 }));
    Ok(json!({
        "evidence": "lidar",
        "count": by_line.len(),
        "onNeighbours": others.len(),
        "neighboursHighest": neighbours_highest,
        "straysLeftOut": strays_at(cloud, |at| place(at).is_some()),
        "lookedAt": looked_at,
        "reachesPastLookedAt": is_past,
        "offset": offset,
        "zRange": range(by_line.iter().map(|at| at[2])),
        "alongRange": range(by_line.iter().map(|at| at[0])),
    }))
}

fn in_box(cloud: &Cloud, low: [f64; 3], high: [f64; 3]) -> Result<Value, BadQuestion> {
    are_near("low", &low)?;
    are_near("high", &high)?;
    for (axis, (low, high)) in ["x", "y", "z"].iter().zip(low.iter().zip(&high)) {
        if low > high {
            refuse(format_args!(
                "low {low} is above high {high} along {axis}: a box takes x0 y0 z0 x1 y1 z1, its low \
                 corner and then its high one"
            ))?;
        }
    }
    let is_in = |at: &[f64; 3]| (0..3).all(|k| (low[k]..=high[k]).contains(&at[k]));
    let (within, others) = taken(cloud, |at| is_in(at).then_some(at));
    let strays = strays_at(cloud, is_in);
    let (looked_at, is_past) = looked_at(cloud, &[[low[0], low[1]], [high[0], high[1]]]);
    let neighbours_highest = highest(others.iter().map(|at| at[2]));
    let answer = |bounds: Value, heights: Value| {
        json!({
            "evidence": "lidar",
            "count": within.len(),
            "onNeighbours": others.len(),
            "neighboursHighest": neighbours_highest,
            "straysLeftOut": strays,
            "lookedAt": looked_at,
            "reachesPastLookedAt": is_past,
            "bounds": bounds,
            "heights": heights,
        })
    };
    if within.is_empty() {
        return Ok(answer(Value::Null, Value::Null));
    }
    let side = |start: f64, of: fn(f64, f64) -> f64| {
        [0, 1, 2].map(|k| told(within.iter().map(|at| at[k]).fold(start, of)))
    };
    let heights = within.iter().map(|at| at[2]).collect();
    let [p5, median, p95] = at_shares(heights, [5.0, 50.0, 95.0]);
    Ok(answer(
        json!({
            "low": side(f64::INFINITY, f64::min),
            "high": side(f64::NEG_INFINITY, f64::max),
        }),
        json!({ "p5": p5, "median": median, "p95": p95 }),
    ))
}

fn height(cloud: &Cloud, at: [f64; 2], radius: f64) -> Result<Value, BadQuestion> {
    are_near("at", &at)?;
    is_over_none("radius", radius)?;
    let (heights, others) = taken(cloud, |[x, y, z]| {
        ((x - at[0]).hypot(y - at[1]) <= radius).then_some(*z)
    });
    let round = [-radius, radius].map(|by| at.map(|along| along + by));
    let (looked_at, is_past) = looked_at(cloud, &round);
    let (count, on_neighbours) = (heights.len(), others.len());
    let neighbours_highest = highest(others.into_iter());
    let [median, highest] = at_shares(heights, [50.0, 100.0]);
    Ok(json!({
        "evidence": "lidar",
        "count": count,
        "onNeighbours": on_neighbours,
        "neighboursHighest": neighbours_highest,
        "lookedAt": looked_at,
        "reachesPastLookedAt": is_past,
        "highest": highest,
        "median": median,
    }))
}

fn section(cloud: &Cloud, z: f64, half: f64) -> Result<Value, BadQuestion> {
    are_near("z", &[z])?;
    is_over_none("half", half)?;
    let tops = cloud.seen_tops();
    let (seen, filled) = (cloud.plan_of(&tops, z), cloud.plan(z));
    let with_points = Mask {
        cells: tops.iter().map(|top| top.is_finite()).collect(),
        ..filled
    };
    let share = filled.and(&with_points).count() as f64 / filled.count() as f64;

    let (mut count, mut on_neighbours) = (0, 0);
    for (i, at) in cloud.points.xyz.iter().enumerate() {
        if (at[2] - z).abs() > half || !cloud.kept[i] {
            continue;
        }
        if cloud.on_neighbours[i] {
            on_neighbours += 1;
        } else if cloud.inside[i] {
            count += 1;
        }
    }
    Ok(json!({
        "evidence": "lidar",
        "count": count,
        "onNeighbours": on_neighbours,
        "withPoints": plan_told(cloud, &seen),
        "filled": plan_told(cloud, &filled),
        "narrowLeftOut": rounded(cloud.narrow_m2(z), 1),
        // both of the filled plan; of one with no cells they are no numbers, and null
        "shareWithPoints": rounded(share, 2),
        "cutOffShare": rounded(cloud.cut_off_share(&filled, &tops, z), 2),
    }))
}

fn plan_told(cloud: &Cloud, plan: &Mask) -> Value {
    let (outlines, holes) = rings(cloud, plan);
    json!({ "area": ground_m2(plan), "outlines": outlines, "holes": holes })
}

fn ground_m2(plan: &Mask) -> f64 {
    rounded(plan.count() as f64 * CELL_M * CELL_M, 1)
}

type Rings = Vec<Vec<[f64; 2]>>;

/// The corners of the rings round a plan, and of those round its holes.
fn rings(cloud: &Cloud, plan: &Mask) -> (Rings, Rings) {
    let (mut outlines, mut holes) = (Vec::new(), Vec::new());
    for polygon in cloud.grid.outline(plan, PLAN_TOLERANCE_M).polygons() {
        for (k, ring) in polygon.rings().iter().enumerate() {
            // never -0
            let corners = corners(ring, area(ring) > 0.0).into_iter();
            let corners = corners.map(|at| at.map(|along| along + 0.0)).collect();
            let list = if k == 0 { &mut outlines } else { &mut holes };
            list.push(corners);
        }
    }
    (outlines, holes)
}
