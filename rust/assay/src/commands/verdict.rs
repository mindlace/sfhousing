//! `verdict`: what a reviewer said of a model, written into its shape file by the worker, bound to
//! the packet that was judged.

use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use serde::Deserialize;

use super::words::Verdict;
use super::{Answer, Job, Stop};
use crate::review::{DATA_FILE, Packet};
use crate::{Ask, Error};

/// A packet has a few hundred bytes a place.
const MOST_BYTES: u64 = 16_000_000;

/// What `verdict-write` answers.
#[derive(Deserialize)]
struct Written {
    line: String,
}

pub fn run(job: &Job, given: &Verdict) -> Result<Answer, Stop> {
    let found = job.find(&given.building)?;
    let bid = &found.bid;
    let Some(file) = job.file(&found)? else {
        let why = format!("{bid} has no shape file: run scripts/assay new {bid}");
        return Err(Stop::asked_wrongly(why));
    };
    let ask = Ask::VerdictWrite {
        towers_dir: job.towers_dir(),
        name: file.name.clone(),
        text: file.text.text.clone(),
        packet: packet(job, bid)?,
        verdict: given.verdict,
        by: given.by,
        why: given.why.clone(),
        date: given.date.clone(),
    };
    let (Written { line }, _) = job.ask(&ask)?;
    Ok(Answer::of(format!("{line}\n")))
}

/// The packet of the building. The folder of --work may be the packet's own, or the one that `review`
/// was given, which holds a folder a building.
fn packet(job: &Job, bid: &str) -> Result<Packet, Stop> {
    let work = job.work(bid);
    let folders = match job.asked.work {
        Some(_) => vec![work.clone(), work.join(bid)],
        None => vec![work.join("review")],
    };
    for folder in &folders {
        if let Some(packet) = read(&folder.join(DATA_FILE), bid)? {
            return Ok(packet);
        }
    }
    let looked: Vec<String> = folders.iter().map(|at| at.display().to_string()).collect();
    Err(Stop::asked_wrongly(format!(
        "no {DATA_FILE} in {}: run scripts/assay review {bid} first",
        looked.join(" or ")
    )))
}

/// None when there is no such file. Only a regular one is opened: a pipe would never end.
fn read(path: &PathBuf, bid: &str) -> Result<Option<Packet>, Stop> {
    match fs::metadata(path) {
        Err(why) if why.kind() == ErrorKind::NotFound => return Ok(None),
        Err(why) => return Err(Stop::asked_wrongly(Error::at(path)(why))),
        Ok(is) if !is.is_file() => return Err(no_packet(path, "it is no regular file", bid)),
        Ok(_) => {}
    }
    let mut text = String::new();
    let file = fs::File::open(path).map_err(Error::at(path));
    file.and_then(|file| {
        let read = file.take(MOST_BYTES).read_to_string(&mut text);
        read.map_err(Error::at(path))
    })
    .map_err(Stop::asked_wrongly)?;
    let packet = serde_json::from_str(&text);
    packet
        .map(Some)
        .map_err(|why| no_packet(path, &why.to_string(), bid))
}

fn no_packet(path: &Path, why: &str, bid: &str) -> Stop {
    Stop::asked_wrongly(format!(
        "{}: no packet ({why}): run scripts/assay review {bid} again",
        path.display()
    ))
}
