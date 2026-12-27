//! `walls`: the lines that the wall points gather on.

use sfh_measure::{WallsAsked, walls_left_out, walls_text};

use super::times::Stage;
use super::{Answer, Job, Stop};

pub fn run(job: &Job, building: &str, asked: &WallsAsked) -> Result<Answer, Stop> {
    let (placed, _turn) = job.placed(building)?;
    let (cloud, _) = job.cloud(&placed, None)?;
    let (text, left_out) = job.times.of(Stage::Measuring, || {
        Ok::<_, Stop>((walls_text(&cloud, asked)?, walls_left_out(&cloud, asked)))
    })?;
    Ok(Answer::of(format!("{}\n{left_out}", text.trim_end())))
}
