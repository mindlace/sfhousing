//! `fold`: a shape file written again with its copies as repeats.

use serde::Deserialize;

use super::{Answer, Job, Stop};
use crate::Ask;

/// What `fold` answers.
#[derive(Deserialize)]
struct Folded {
    line: String,
}

pub fn run(job: &Job, building: &str) -> Result<Answer, Stop> {
    let found = job.find(building)?;
    let Some(file) = job.file(&found)? else {
        let bid = &found.bid;
        let why = format!("{bid} has no shape file: run scripts/assay new {bid}");
        return Err(Stop::asked_wrongly(why));
    };
    let ask = Ask::Fold {
        towers_dir: job.towers_dir(),
        name: file.name,
        text: file.text.text.clone(),
    };
    // as the check of `try`: it reads no points
    let _turn = job.turn(1)?;
    let (Folded { line }, _) = job.ask(&ask)?;
    Ok(Answer::of(format!("{line}\n")))
}
