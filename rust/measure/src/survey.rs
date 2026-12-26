//! Questions to the points: what agents wrote Python of their own for.

use serde_json::{Value, json};

use crate::cloud::percentiles;
use crate::outline::area;
use crate::profile::{PLAN_TOLERANCE_M, corners};
use crate::question::{are_near, is_over_none, refuse};
use crate::report::rounded;
use crate::{BadQuestion, CELL_M, Cloud};

/// All of it in the building's frame, in metres.
#[derive(Debug, Clone, PartialEq)]
pub enum Question {
    /// The points at most `within` to either side of the line, and beside it, not past its ends.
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
    /// at most `half` over or under it. What stands free under a roof is not told from a wall.
    Section {
        z: f64,
        half: f64,
    },
}

/// What the points say, with how many they are and that they are the survey's. Strays and noise are
/// in no answer, nor is a point past the cloud's grid, which ends some metres past the building; a
/// neighbour's points before that are. Places are to 1 cm, a section's corners to 0.1 m, and what
/// no point tells is null.
pub fn answer(cloud: &Cloud, question: &Question) -> Result<Value, BadQuestion> {
    match question {
        Question::Near {
            from,
            to,
            z,
            within,
        } => near(cloud, *from, *to, *z, *within),
        Question::Box { low, high } => in_box(cloud, *low, *high),
        Question::Height { at, radius } => height(cloud, *at, *radius),
        Question::Section { z, half } => section(cloud, *z, *half),
    }
}

/// The points that answer.
fn kept(cloud: &Cloud) -> impl Iterator<Item = &[f64; 3]> {
    let pairs = cloud.points.xyz.iter().zip(&cloud.kept);
    pairs.filter(|(_, kept)| **kept).map(|(at, _)| at)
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
    let by_line: Vec<[f64; 3]> = kept(cloud)
        .filter(|at| (low..=high).contains(&at[2]))
        .map(|at| {
            let away = [at[0] - from[0], at[1] - from[1]];
            [away[0] * x + away[1] * y, away[1] * x - away[0] * y, at[2]]
        })
        .filter(|[along, left, _]| (0.0..=length).contains(along) && left.abs() <= within)
        .collect();
    let left = by_line.iter().map(|at| at[1]).collect();
    let [p10, median, p90] = at_shares(left, [10.0, 50.0, 90.0]);
    let offset = (!by_line.is_empty()).then(|| json!({ "median": median, "p10": p10, "p90": p90 }));
    Ok(json!({
        "evidence": "lidar",
        "count": by_line.len(),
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
            refuse(format_args!("low {low} is above high {high} along {axis}"))?;
        }
    }
    let within: Vec<&[f64; 3]> = kept(cloud)
        .filter(|at| (0..3).all(|k| (low[k]..=high[k]).contains(&at[k])))
        .collect();
    let answer = |bounds: Value, heights: Value| {
        json!({
            "evidence": "lidar",
            "count": within.len(),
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
    let heights: Vec<f64> = kept(cloud)
        .filter(|[x, y, _]| (x - at[0]).hypot(y - at[1]) <= radius)
        .map(|at| at[2])
        .collect();
    let count = heights.len();
    let [median, highest] = at_shares(heights, [50.0, 100.0]);
    Ok(json!({
        "evidence": "lidar",
        "count": count,
        "highest": highest,
        "median": median,
    }))
}

fn section(cloud: &Cloud, z: f64, half: f64) -> Result<Value, BadQuestion> {
    are_near("z", &[z])?;
    is_over_none("half", half)?;
    let plan = cloud.seen_plan(z);
    let ground = cloud.grid.outline(&plan, PLAN_TOLERANCE_M);
    let (round, holes): (Vec<_>, Vec<_>) = ground
        .polygons()
        .flat_map(|polygon| polygon.rings().into_iter().enumerate())
        .partition(|(k, _)| *k == 0);
    let told_of = |rings: Vec<(usize, Vec<[f64; 2]>)>| -> Vec<Vec<[f64; 2]>> {
        let corners = |(_, ring): (usize, Vec<[f64; 2]>)| corners(&ring, area(&ring) > 0.0);
        rings.into_iter().map(corners).collect()
    };
    Ok(json!({
        "evidence": "lidar",
        "count": kept(cloud).filter(|at| (at[2] - z).abs() <= half).count(),
        "area": rounded(plan.count() as f64 * CELL_M * CELL_M, 1),
        "outlines": told_of(round),
        "holes": told_of(holes),
    }))
}
