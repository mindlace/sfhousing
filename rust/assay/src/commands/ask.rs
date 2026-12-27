//! `ask`: a question to the points, answered in one line of JSON, or a list of them.

use serde_json::{Value, json};
use sfh_measure::{BadQuestion, Cloud, Question, answer};

use super::times::Stage;
use super::words::{Listed, questions};
use super::{Answer, Job, Stop};

/// How long the rings of a section may be together, as they are printed, unless all are asked for. A
/// whole answer can be 32 KB, most of it the edges of single cells.
const RINGS_BYTES: usize = 4000;

pub fn run(job: &Job, building: &str, question: &Question, all: bool) -> Result<Answer, Stop> {
    let (placed, _turn) = job.placed(building)?;
    // the points alone: an answer does not turn on what the file has
    let (cloud, _) = job.cloud(&placed, None)?;
    let found = answered(job, &cloud, question, all)?;
    Ok(Answer::of(format!("{found}\n")))
}

/// Answers each question of the client's standard input in its turn, all from one job's points. One
/// that is asked wrongly has its error in the place of an answer.
pub fn run_each(job: &Job, building: &str) -> Result<Answer, Stop> {
    let list = job.request.input.as_deref().unwrap_or_default();
    let list = questions(list).map_err(Stop::asked_wrongly)?;
    let (placed, _turn) = job.placed(building)?;
    let (cloud, _) = job.cloud(&placed, None)?;
    let mut said = Answer::default();
    let mut bad = 0;
    for Listed { line, asked } in &list {
        if (job.gone)() {
            return Err(Stop::Gone);
        }
        let found = asked.clone().and_then(|(question, all)| {
            answered(job, &cloud, &question, all).map_err(|why| why.to_string())
        });
        let found = found.unwrap_or_else(|why| {
            bad += 1;
            json!({ "asked": line, "error": why })
        });
        said.out += &format!("{found}\n");
    }
    if bad > 0 {
        let of = list.len();
        let have = if bad == 1 { "has" } else { "have" };
        said.err = format!("{bad} of {of} questions {have} an error in place of an answer\n");
        said.code = 2;
    }
    Ok(said)
}

fn answered(
    job: &Job,
    cloud: &Cloud,
    question: &Question,
    all: bool,
) -> Result<Value, BadQuestion> {
    let measure = || answer(cloud, question);
    let mut found = job.times.of(Stage::Measuring, measure)?;
    if matches!(question, Question::Section { .. }) && !all {
        keep_the_largest(&mut found, RINGS_BYTES);
    }
    Ok(found)
}

/// The lists of a section's rings, those that say the most first.
const RINGS: [[&str; 2]; 4] = [
    ["filled", "outlines"],
    ["filled", "holes"],
    ["withPoints", "outlines"],
    ["withPoints", "holes"],
];

/// Leaves out the smallest rings of a section past `most` bytes, and says how many. The first is
/// given whatever its length.
fn keep_the_largest(section: &mut Value, most: usize) {
    let mut left = most;
    let mut is_first = true;
    let mut left_out = Vec::new();
    for [plan, kind] in RINGS {
        let Some(rings) = section[plan][kind].as_array_mut() else {
            continue;
        };
        rings.sort_by(|a, b| area(b).total_cmp(&area(a)));
        let count = rings.len();
        let kept = rings.iter().take_while(|ring| {
            let length = ring.to_string().len();
            let has_room = is_first || length <= left;
            is_first = false;
            // none that is smaller comes after one that has no room
            left = if has_room {
                left.saturating_sub(length)
            } else {
                0
            };
            has_room
        });
        let kept = kept.count();
        rings.truncate(kept);
        if kept < count {
            left_out.push(format!("{} of {count} {plan} {kind}", count - kept));
        }
    }
    if !left_out.is_empty() {
        let what = left_out.join(", ");
        section["leftOut"] = json!(format!("{what}, the smallest: --all gives every ring"));
    }
}

/// The ground within a ring.
fn area(ring: &Value) -> f64 {
    let corners = ring.as_array().map_or(&[][..], Vec::as_slice);
    let along = |at: &Value, axis: usize| at[axis].as_f64().unwrap_or_default();
    let next = corners.iter().cycle().skip(1);
    let twice = corners
        .iter()
        .zip(next)
        .map(|(a, b)| along(a, 0) * along(b, 1) - along(b, 0) * along(a, 1));
    twice.sum::<f64>().abs() / 2.0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(side: f64) -> Value {
        json!([[0.0, 0.0], [side, 0.0], [side, side], [0.0, side]])
    }

    #[test]
    fn the_largest_rings_are_kept_and_the_rest_are_counted() {
        let section = json!({
            "count": 5,
            "filled": { "area": 126.0, "outlines": [square(1.5), square(9.5), square(6.5)], "holes": [] },
            "withPoints": { "area": 90.0, "outlines": [square(9.5)], "holes": [square(2.5)] }
        });
        let mut whole = section.clone();
        keep_the_largest(&mut whole, 4000);
        assert_eq!(whole["leftOut"], Value::Null);
        assert_eq!(whole["filled"]["outlines"][0], square(9.5));

        let mut two = section.clone();
        keep_the_largest(&mut two, 2 * square(9.5).to_string().len());
        assert_eq!(two["filled"]["outlines"], json!([square(9.5), square(6.5)]));
        assert_eq!(two["withPoints"]["outlines"], json!([]));
        assert_eq!(
            two["leftOut"],
            "1 of 3 filled outlines, 1 of 1 withPoints outlines, 1 of 1 withPoints holes, the \
             smallest: --all gives every ring"
        );
        assert_eq!(two["filled"]["area"], 126.0);

        let mut none = section;
        keep_the_largest(&mut none, 1);
        assert_eq!(none["filled"]["outlines"], json!([square(9.5)]));
    }
}
