//! `try`: is the shape allowed, and is it the building?

use std::thread;

use serde::Deserialize;
use sfh_measure::{Scene, Triangle, sheet, try_report};

use super::times::Stage;
use super::{Answer, Cut, Job, NO_EVIDENCE, Placed, Stop, frame_problem, within_reach};
use crate::{Ask, Turn};

/// What `check` answers.
#[derive(Deserialize)]
pub struct Checked {
    pub ok: bool,
    lines: Vec<String>,
    /// None of a file that could not be read.
    #[serde(default)]
    frame: Option<serde_json::Value>,
    /// Of the finished pieces, whose corners come first beside the answer; those of the shape before
    /// it is cut by lot come after them.
    #[serde(default)]
    pub triangles: usize,
    /// The widest first.
    #[serde(default)]
    pub shared: Vec<SharedGround>,
    /// The neighbours' files that could not be read.
    #[serde(default)]
    pub unread: Vec<String>,
}

/// Ground that another building's shape stands on too.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedGround {
    pub bid: String,
    pub name: String,
    pub m2: f64,
    pub width_m: f64,
    places: usize,
    /// x0, y0, x1, y1 in the frame of this building's file.
    pub bounds: [f64; 4],
    /// None when one of the two stands over the other.
    pub heights: Option<[f64; 2]>,
}

/// Lines of shared ground, without `--all`.
const MOST_SHARED: usize = 4;

/// Corners as a worker gives them.
pub struct Meshes<'a> {
    /// What the map draws, cut by lot: this is measured.
    pub pieces: &'a [u8],
    /// The shape whole: this is drawn, with no edge where two lots meet.
    pub joined: &'a [u8],
}

impl<'a> Meshes<'a> {
    pub fn of(bytes: &'a [u8], triangles: usize) -> Result<Meshes<'a>, Stop> {
        const TRIANGLE_BYTES: usize = size_of::<Triangle>();
        let parts = bytes.split_at_checked(TRIANGLE_BYTES.saturating_mul(triangles));
        let (pieces, joined) =
            parts.ok_or_else(|| Stop::Failed("the check gave too few corners".into()))?;
        Ok(Meshes { pieces, joined })
    }
}

pub fn run(job: &Job, building: &str, all: bool) -> Result<Answer, Stop> {
    let found = job.find(building)?;
    let Some(file) = job.file(&found)? else {
        let bid = &found.bid;
        let why = format!("{bid} has no shape file: run scripts/assay new {bid}");
        return Err(Stop::asked_wrongly(why));
    };
    let ask = Ask::Check {
        towers_dir: job.towers_dir(),
        name: file.name.clone(),
        text: file.text.text.clone(),
    };
    let Some(head) = file.head.clone() else {
        // no frame to read the evidence in: the check says what is wrong with the file
        return checked_alone(job, &ask, &found.bid, all);
    };
    let in_map = match job.site(&found.bid, &head.replaces) {
        // the check tells of a building that it replaces and that is not there, and of the rest
        Err(Stop::Refused { .. }) if !head.replaces.is_empty() => {
            let mut answer = checked_alone(job, &ask, &found.bid, all)?;
            answer.out += "nothing is measured before `replaces` names buildings that are there\n";
            return Ok(answer);
        }
        in_map => in_map?,
    };
    if let Some(why) = frame_problem(&in_map, &head.frame) {
        // the check would tell of each part that it stands outside, and not why
        return Ok(Answer {
            code: 1,
            out: format!("  FAULT {why}\n"),
            err: String::new(),
        });
    }
    let placed = Placed::of(found.bid, Some(file), in_map, head.frame);
    let ((checked, bytes), points, turn) = checked_and_read(job, &ask, &placed)?;
    let Checked {
        ok,
        lines,
        frame,
        triangles,
        shared,
        unread,
    } = checked;
    let mut answer = Answer {
        code: i32::from(!ok),
        out: told(&lines) + &shared_told(&shared, &unread, &placed.bid, all),
        err: String::new(),
    };
    let measured = points.and_then(|()| {
        let meshes = Meshes::of(&bytes, triangles)?;
        measure(job, &placed, &meshes, frame.is_some(), all)
    });
    drop(turn);
    match measured {
        Ok(text) => answer.out += &text,
        Err(Stop::Gone) => return Err(Stop::Gone),
        Err(Stop::Refused { why, code }) => {
            answer.err = format!("{why}\n");
            answer.code = answer.code.max(code);
        }
        Err(Stop::Failed(why)) => {
            answer.err = format!("not measured: {why}\n");
            answer.code = if ok { 2 } else { 1 };
        }
    }
    Ok(answer)
}

/// What `checked_and_read` gives.
type Read<'a> = ((Checked, Vec<u8>), Result<(), Stop>, Turn<'a>);

/// The check's answer with its corners, whether the building's points could be read, and the slots
/// that the work on them takes. A survey that cannot be read does not keep the check from its answer.
pub fn checked_and_read<'a>(job: &'a Job, ask: &Ask, placed: &Placed) -> Result<Read<'a>, Stop> {
    let weight = job.weight(&placed.in_map);
    let mut turn = job.turn(1)?;
    let (checked, points) = match weight {
        // The check reads no points, and may take far longer than they do: their slots wait for it.
        Ok(weight) if weight > 1 => {
            let checked = job.ask::<Checked>(ask)?;
            turn = job.turn_again(turn, weight)?;
            (Ok(checked), Ok(Ok(())))
        }
        weight => thread::scope(|scope| {
            let read = scope.spawn(|| {
                weight?;
                let points = job.points(&placed.in_map, placed.points_key(), &placed.frame);
                points.map(drop)
            });
            let checked = job.ask::<Checked>(ask);
            (checked, read.join())
        }),
    };
    let broke_off = |_| Err(Stop::Failed("the reading of the points broke off".into()));
    Ok((checked?, points.unwrap_or_else(broke_off), turn))
}

/// The check's answer about a file that nothing can be measured of.
fn checked_alone(job: &Job, ask: &Ask, bid: &str, all: bool) -> Result<Answer, Stop> {
    let _turn = job.turn(1)?;
    let (checked, _) = job.ask::<Checked>(ask)?;
    let Checked {
        ok,
        lines,
        shared,
        unread,
        ..
    } = checked;
    Ok(Answer {
        code: i32::from(!ok),
        out: told(&lines) + &shared_told(&shared, &unread, bid, all),
        err: String::new(),
    })
}

/// The check's lines with the faults first: they are what is to be done.
fn told(lines: &[String]) -> String {
    let is_fault = |line: &&String| line.trim_start().starts_with("FAULT");
    let heads_faults = |lines: &[String]| lines.first().is_some_and(|line| line.ends_with(':'));
    // of a file that breaks the form, the first line names it for the faults under it
    let (first, rest) = lines.split_at(usize::from(heads_faults(lines)));
    let faults = rest.iter().filter(is_fault);
    let others = rest.iter().filter(|line| !is_fault(line));
    let in_order = first.iter().chain(faults).chain(others);
    in_order.map(|line| format!("{line}\n")).collect()
}

/// What other files draw on this one's ground: to be settled, and no fault of either.
fn shared_told(shared: &[SharedGround], unread: &[String], bid: &str, all: bool) -> String {
    let most = if all { shared.len() } else { MOST_SHARED };
    let mut out: String = shared.iter().take(most).map(SharedGround::told).collect();
    let more = shared.len().saturating_sub(most);
    if more > 0 {
        out += &format!("{more} more SHARED GROUND: scripts/assay try {bid} --all names them\n");
    }
    if !shared.is_empty() {
        out += "  SHARED GROUND: no fault, a place to settle. Where the points show the shared wall, \
                end your shape at it; else at the mapped line. The other file is not yours to \
                change: when it is the one to move, say it in your report\n";
    }
    for name in unread {
        out += &format!("  not held to {name}, a neighbour's, which cannot be read as it is now\n");
    }
    out
}

impl SharedGround {
    fn told(&self) -> String {
        // no -0.0
        let [x0, y0, x1, y1] = self.bounds.map(tenths);
        let places = match self.places {
            0 | 1 => String::new(),
            places => format!("{places} places in "),
        };
        let heights = match self.heights.map(|ends| ends.map(tenths)) {
            Some([from, to]) => format!("both stand there from z {from:.1} to {to:.1}"),
            None => "one stands over the other".to_owned(),
        };
        format!(
            "SHARED GROUND {:.1} m2, {:.1} m wide on average, with {} ({}): {places}x {x0:.1} to \
             {x1:.1}, y {y0:.1} to {y1:.1}; {heights}\n",
            self.m2, self.width_m, self.bid, self.name
        )
    }
}

fn tenths(metres: f64) -> f64 {
    (metres * 10.0).round() / 10.0 + 0.0
}

/// How the finished pieces stand against the points, and the sheet of the whole shape; of a shape
/// that a fault left without pieces, the points alone.
fn measure(
    job: &Job,
    placed: &Placed,
    Meshes { pieces, joined }: &Meshes,
    is_read: bool,
    all: bool,
) -> Result<String, Stop> {
    let cut = within_reach(&placed.site, pieces);
    let (cut, unread) = match cut {
        Ok(cut) => (cut, None),
        Err(why) => (
            Cut {
                triangles: Vec::new(),
                goes_on_m: None,
            },
            Some(why),
        ),
    };
    let has_model = !cut.triangles.is_empty();
    let model = has_model.then_some(&cut.triangles[..]);
    let (cloud, _) = match job.cloud(placed, model) {
        Err(Stop::Refused { why, .. }) if why.ends_with(NO_EVIDENCE) => {
            return Ok(format!("{NO_EVIDENCE}: nothing is measured or drawn\n"));
        }
        cloud => cloud?,
    };
    let mut scene = Scene {
        bid: &placed.bid,
        angle_deg: placed.frame.angle_deg,
        site: &placed.site,
        cloud: &cloud,
        shapes: vec![],
    };
    let mut out = cut.told().unwrap_or_default();
    let picture = if let Some(model) = model {
        let whole = within_reach(&placed.site, joined).map_err(Stop::Failed)?;
        scene.shapes.push(("model", &whole.triangles));
        let tried = job.times.of(Stage::Measuring, || {
            try_report(&cloud, &placed.site, model, all)
        });
        out += &tried.text;
        job.times.of(Stage::Drawing, || {
            sheet(&scene, &tried.patches, Some(&tried.offsets))
        })
    } else {
        if let Some(why) = unread {
            out += &format!("the shape cannot be drawn: {why}\n");
        }
        out += "nothing is measured: a fault left no finished pieces, and the sheet shows the \
                points alone\n";
        // `look` draws only what the worker can read
        if is_read {
            out += &format!(
                "to see the shape as the file has it: scripts/assay look {} slices\n",
                placed.bid
            );
        }
        job.times.of(Stage::Drawing, || sheet(&scene, &[], None))
    };
    out += &job.save(&placed.bid, "sheet", &picture)?;
    Ok(out)
}

/// The sheet of a file that was just made.
pub fn sheet_of(job: &Job, placed: &Placed) -> Result<String, Stop> {
    let cut = job.model(placed)?;
    let model = cut.as_ref().map(|cut| &cut.triangles[..]);
    let (cloud, _) = job.cloud(placed, model)?;
    let scene = Scene {
        bid: &placed.bid,
        angle_deg: placed.frame.angle_deg,
        site: &placed.site,
        cloud: &cloud,
        shapes: model.map(|model| ("model", model)).into_iter().collect(),
    };
    let tried = job.times.of(Stage::Measuring, || {
        model.map(|model| try_report(&cloud, &placed.site, model, false))
    });
    let picture = job.times.of(Stage::Drawing, || match &tried {
        Some(tried) => sheet(&scene, &tried.patches, Some(&tried.offsets)),
        None => sheet(&scene, &[], None),
    });
    job.save(&placed.bid, "sheet", &picture)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(lines: &[&str]) -> Vec<String> {
        lines.iter().map(|line| (*line).to_owned()).collect()
    }

    #[test]
    fn the_faults_come_first_but_after_the_name_of_a_broken_file() {
        let sound = lines(&[
            "closed, 12 triangles",
            "  note  a",
            "  FAULT b",
            "check: 1 fault(s)",
        ]);
        let first = "  FAULT b\nclosed, 12 triangles\n  note  a\ncheck: 1 fault(s)\n";
        assert_eq!(told(&sound), first);
        let broken = lines(&[
            "L1_b1.json:",
            "  FAULT frame: expected",
            "  FAULT shape: expected",
        ]);
        assert_eq!(told(&broken), broken.join("\n") + "\n");
    }
}
