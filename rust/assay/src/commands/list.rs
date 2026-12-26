//! `list`: the buildings on a lot, or all that are still to model.

use serde::Deserialize;

use super::{Answer, Job, Stop};
use crate::Ask;

#[derive(Deserialize)]
struct Listed {
    lines: Vec<String>,
    /// The files that could not be read.
    notes: Vec<String>,
}

pub fn run(job: &Job, building: Option<&str>, json: bool) -> Result<Answer, Stop> {
    let ask = Ask::List {
        towers_dir: job.towers_dir(),
        building: building.map(str::to_owned),
        json,
    };
    let _turn = job.turn(1)?;
    let (Listed { lines, notes }, _) = job.tools.workers.ask(&ask)?;
    let text = |lines: &[String]| lines.iter().map(|line| format!("{line}\n")).collect();
    Ok(Answer {
        code: 0,
        out: text(&lines),
        err: text(&notes),
    })
}
