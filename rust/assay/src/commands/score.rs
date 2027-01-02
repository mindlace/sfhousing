//! `score`: the plain shape and the file's on the same points, without the trees that its review
//! excuses, written into the file by the worker.

use std::sync::Arc;

use serde::Deserialize;
use sfh_measure::{Cloud, plan_outline, score_report};

use super::times::Stage;
use super::trees::{Listed, left_out};
use super::words::Part;
use super::{Answer, Job, Stop};
use crate::{Ask, WorkerError, shape_file};

/// What `score-stale` answers.
#[derive(Deserialize)]
struct Stale {
    stale: Vec<OfFile>,
    /// Those that cannot be asked about.
    failed: Vec<OfFile>,
}

#[derive(Deserialize)]
struct OfFile {
    name: String,
    why: String,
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
        return Err(no_file(&found.bid));
    };
    let (name, text) = (file.name.clone(), file.text.text.clone());
    let hold = Ask::ScoreHold {
        towers_dir: job.towers_dir(),
        name: name.clone(),
        text: text.clone(),
    };
    let (listed, _): (Listed, _) = job.ask(&hold)?;

    let (placed, _turn) = job.place(found, Some(file))?;
    let Some(cut) = job.model(&placed)? else {
        return of_today(job, building);
    };
    if let Some(far) = cut.goes_on_m {
        let why = format!("{name}: the shape goes on to {far:.0} m past the footprint: no score");
        return Err(Stop::cannot(why));
    }
    let model = &cut.triangles[..];
    let (cloud, all, trees) = if listed.trees.is_empty() {
        let (cloud, all) = job.cloud(&placed, Some(model))?;
        (cloud, all, None)
    } else {
        let (all, trees) = left_out(job, &placed, &name, &text, &listed)?;
        let cloud = job.times.of(Stage::Measuring, || {
            Cloud::of(all.clone(), &placed.site, &[plan_outline(model)])
        });
        (placed.surveyed(Arc::new(cloud))?, all, Some(trees))
    };
    let today = job.today(&placed)?;
    let (report, measured) = job.times.of(Stage::Measuring, || {
        score_report(&cloud, &all, &placed.site, &today, Some(model))
    });
    let write = Ask::ScoreWrite {
        towers_dir: job.towers_dir(),
        name,
        text,
        measured,
        trees,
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

/// How many files a worker is asked about at once, of the 60 s of processor time and the 1 GB it may
/// have. Making the plain shapes of 50 took 19 s and 971 MB at the most, over all the city's files;
/// all of them in one ask passed 1 GB. A batch that passes a limit all the same is asked in halves.
const FILES_AT_ONCE: usize = 50;
/// When the worker fails at so many files in a row, each asked about by itself, it is no fault of
/// theirs and the rest are not asked about.
const MOST_FAILURES: usize = 8;

fn no_file(bid: &str) -> Stop {
    Stop::asked_wrongly(format!(
        "{bid} has no shape file: run scripts/assay new {bid}"
    ))
}

/// Why the comparison of each building's file is out of date, or with no buildings of every file: a
/// line a file, its name first, and nothing of one in date. Those that cannot be asked about are
/// told as errors, with code 1, as is a file at which the worker fails; nothing is measured.
pub fn why(job: &Job, buildings: &[String]) -> Result<Answer, Stop> {
    let mut names = Vec::new();
    let mut err = String::new();
    for building in buildings {
        let named = job.find(building).and_then(|found| {
            let none = || no_file(&found.bid);
            found.name.ok_or_else(none)
        });
        match named {
            Ok(name) => names.push(name),
            Err(Stop::Refused { why, .. }) if buildings.len() > 1 => {
                err += &shape_file::told_of(building, &why);
            }
            Err(why) => return Err(why),
        }
    }
    if buildings.is_empty() {
        // code 1 is for files that are named: here nothing is told of any
        let all = shape_file::all(&job.request.worktree);
        let all = all.map_err(|why| Stop::Failed(why.to_string()))?;
        names = all.into_iter().map(|(name, _)| name).collect();
    }
    let told = |files: Vec<OfFile>| -> String {
        let line = |OfFile { name, why }: &OfFile| shape_file::told_of(name, why);
        files.iter().map(line).collect()
    };
    let mut out = String::new();
    let mut failures = 0;
    let mut left: Vec<&[String]> = names.chunks(FILES_AT_ONCE).rev().collect();
    while let Some(names) = left.pop() {
        if (job.gone)() {
            return Err(Stop::Gone);
        }
        let ask = Ask::ScoreStale {
            towers_dir: job.towers_dir(),
            names: names.to_vec(),
        };
        match (job.ask::<Stale>(&ask), names) {
            (Ok((Stale { stale, failed }, _)), _) => {
                failures = 0;
                out += &told(stale);
                err += &told(failed);
            }
            (Err(why @ WorkerError::Refused { .. }), _) => {
                return Err(Stop::Failed(why.to_string()));
            }
            (Err(why), [name]) => {
                failures += 1;
                err += &shape_file::told_of(name, &why.to_string());
                let unasked: usize = left.iter().map(|names| names.len()).sum();
                if failures == MOST_FAILURES && unasked > 0 {
                    err += &format!(
                        "a worker failed at {failures} files in a row: {unasked} more were not \
                         asked about\n"
                    );
                    break;
                }
            }
            (Err(_), names) => {
                let (first, second) = names.split_at(names.len() / 2);
                left.extend([second, first]);
            }
        }
    }
    let code = i32::from(!err.is_empty());
    Ok(Answer { code, out, err })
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

/// Of a building with no file, how the plain shape stands against the points.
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
