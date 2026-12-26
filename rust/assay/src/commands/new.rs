//! `new`: a shape file to start from.

use serde::Deserialize;

use super::{Answer, Job, NO_EVIDENCE, Stop, try_shape};
use crate::Ask;

/// What `new` answers.
#[derive(Deserialize)]
struct Written {
    path: String,
}

pub fn run(job: &Job, building: &str) -> Result<Answer, Stop> {
    let found = job.find(building)?;
    if let Some(name) = &found.name {
        let path = job.towers_dir().join(name);
        return Err(Stop::asked_wrongly(format!("{} exists", path.display())));
    }
    let bid = found.bid;
    if found.lots.is_empty() {
        return Err(Stop::cannot(format!("{bid} stands on no lot")));
    }
    let site = job.site(&bid, &[])?;
    let turn = job.turn(job.weight(&site)?)?;
    let Some(draft) = job.draft(&site)? else {
        return Err(Stop::cannot_run(format!("{bid}: {NO_EVIDENCE}")));
    };
    let ask = Ask::New {
        towers_dir: job.towers_dir(),
        bid: bid.clone(),
        draft,
    };
    let (Written { path }, _) = job.tools.workers.ask(&ask)?;
    drop(turn);

    // from here on the file is there, whatever becomes of its picture
    let mut out = format!("{path}\n");
    let drawn = job.placed(&bid).and_then(|(placed, _turn)| {
        if let Some([x0, y0, x1, y1]) = placed.site.boundary().bounds() {
            out += &format!(
                "space: x {x0:.1} to {x1:.1}, y {y0:.1} to {y1:.1} (its lots and footprint plus 2 m)\n"
            );
        }
        try_shape::sheet_of(job, &placed)
    });
    match drawn {
        Ok(line) => out += &line,
        Err(Stop::Gone) => return Err(Stop::Gone),
        Err(Stop::Refused { why, .. } | Stop::Failed(why)) => {
            return Ok(Answer {
                code: 1,
                out,
                err: format!("the file is written, but not drawn: {why}\n"),
            });
        }
    }
    Ok(Answer::of(out))
}
