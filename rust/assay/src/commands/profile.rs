//! `profile`: the building's plan by height, as the points have it.

use sfh_measure::{narrow_text, profile_text};

use super::times::Stage;
use super::{Answer, Job, Stop};

const SHIFT_DOUBTED: &str = "note: this building's LiDAR-to-footprint shift is doubted: trust the \
                             points, not the footprint\n";

pub fn run(job: &Job, building: &str, step: f64) -> Result<Answer, Stop> {
    let (placed, _turn) = job.placed(building)?;
    let (cloud, _) = job.cloud(&placed, None)?;
    let angle = placed.frame.angle_deg;
    let (text, narrow) = job.times.of(Stage::Measuring, || {
        let text = profile_text(&placed.bid, angle, &placed.site, &cloud, step)?;
        Ok::<_, Stop>((text, narrow_text(&cloud, step)))
    })?;
    let note = if placed.in_map.shift_doubted {
        SHIFT_DOUBTED
    } else {
        ""
    };
    Ok(Answer::of(format!("{note}{}\n{narrow}", text.trim_end())))
}
