//! `score`: today's shape and the file's on the same points, written to the file.

use serde::Deserialize;
use sfh_measure::score_report;

use super::times::Stage;
use super::words::Part;
use super::{Answer, Job, Stop};
use crate::Ask;

/// What `score-hold` answers.
#[derive(Deserialize)]
struct Held {
    why: Option<String>,
}

/// What `score-write` answers.
#[derive(Deserialize)]
struct Written {
    line: String,
}

pub fn run(job: &Job, building: &str, dry_run: bool, part: Part) -> Result<Answer, Stop> {
    let found = job.find(building)?;
    let file = job.file(&found)?;
    let Some(file) = file else {
        if part == Part::Whole {
            return of_today(job, building);
        }
        let bid = &found.bid;
        let why = format!("{bid} has no shape file: run scripts/assay new {bid}");
        return Err(Stop::asked_wrongly(why));
    };
    let (name, text) = (file.name.clone(), file.text.text.clone());
    let hold = Ask::ScoreHold {
        towers_dir: job.towers_dir(),
        name: name.clone(),
        text: text.clone(),
        stale: part == Part::Why,
    };
    let (Held { why }, _) = job.ask(&hold)?;
    if part == Part::Why {
        let line = why.map(|why| format!("{name}: {why}\n"));
        return Ok(Answer::of(line.unwrap_or_default()));
    }

    let (placed, _turn) = job.place(found, Some(file))?;
    let Some(cut) = job.model(&placed)? else {
        return of_today(job, building);
    };
    if let Some(far) = cut.goes_on_m {
        let why = format!("{name}: the shape goes on to {far:.0} m past the footprint: no score");
        return Err(Stop::cannot(why));
    }
    let model = &cut.triangles[..];
    let (cloud, all) = job.cloud(&placed, Some(model))?;
    let today = job.today(&placed)?;
    let (report, measured) = job.times.of(Stage::Measuring, || {
        score_report(&cloud, &all, &placed.site, &today, Some(model))
    });
    let write = Ask::ScoreWrite {
        towers_dir: job.towers_dir(),
        name,
        text,
        measured,
        dry_run,
    };
    let (Written { line }, _) = job.ask(&write)?;
    Ok(Answer::of(match part {
        Part::Whole => {
            let note = zeros_told(&report, &placed.bid);
            format!("{}\n{note}{line}\n", report.trim_end())
        }
        _ => format!("{line}\n"),
    }))
}

/// What a LiDAR top of 0.0 is, when the report has one: the measure takes no point for the ground.
fn zeros_told(report: &str, bid: &str) -> String {
    if !report.contains("LiDAR top    0.0") {
        return String::new();
    }
    format!(
        "a LiDAR top of 0.0 is a place with no point, or with a top under 2.5 m: scripts/assay try \
         {bid} tells which\n"
    )
}

/// Of a building with no file, how what is drawn now stands against the points.
fn of_today(job: &Job, building: &str) -> Result<Answer, Stop> {
    let (placed, _turn) = job.placed(building)?;
    let (cloud, all) = job.cloud(&placed, None)?;
    let today = job.today(&placed)?;
    let (report, _) = job.times.of(Stage::Measuring, || {
        score_report(&cloud, &all, &placed.site, &today, None)
    });
    Ok(Answer::of(format!("{}\n", report.trim_end())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_top_of_nothing_is_no_height() {
        // as `score_report` has it, whose lines the Python's hold in place
        let line = |top: f64| format!("  EXTRA      49 m2,   2450 m3: LiDAR top {top:6.1}, model");
        assert_eq!(zeros_told(&line(10.0), "made"), "");
        let said = zeros_told(&line(0.0), "made");
        assert!(
            said.ends_with("scripts/assay try made tells which\n"),
            "{said}"
        );
    }
}
