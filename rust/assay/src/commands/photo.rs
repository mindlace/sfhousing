//! `photo`: the City's aerial photos of the building.

use std::cell::Cell;
use std::time::Instant;

use sfh_evidence::photo::{self, Fetched};

use super::times::Stage;
use super::{Answer, Job, Placed, Stop};
use crate::Reply;

/// The most metres past the footprint.
const MOST_MARGIN_M: f64 = 200.0;

/// Fetches without slots, which other jobs may need, and takes one to draw.
pub fn run(job: &Job, building: &str, years: &[u32], margin: f64) -> Result<Answer, Stop> {
    if !(0.0..=MOST_MARGIN_M).contains(&margin) {
        let why = format!("--margin has to be 0 to {MOST_MARGIN_M:.0} m");
        return Err(Stop::asked_wrongly(why));
    }
    let placed = job.placed_in_no_turn(building)?;
    let (site, frame) = (&placed.in_map, &placed.frame);
    let store = &job.tools.imagery;
    let mut answer = Answer {
        code: 1,
        ..Answer::default()
    };
    let mut has_failed = false;
    let wait = Wait::begin();
    for (k, &year) in years.iter().enumerate() {
        let fetched = match fetched(job, &placed, year, margin, &wait, &years[k + 1..]) {
            Ok(fetched) => fetched,
            // the other years' photos are told all the same
            Err(Stop::Failed(why)) => {
                answer.err += &format!("no photo of {year}: {why}\n");
                has_failed = true;
                continue;
            }
            Err(stop) => return Err(stop),
        };
        if fetched.missing == fetched.tiles {
            answer.out += &format!("the City has no {year} photo here\n");
            continue;
        }
        let _turn = job.turn(1)?;
        let draw = || photo::draw(site, frame, &fetched, store);
        let picture = job.times.of(Stage::Drawing, draw);
        answer.out += &job.save(&placed.bid, &format!("photo-{year}"), &picture)?;
        if fetched.missing > 0 {
            answer.out += &format!(
                "  the City has no {year} photo of {} of its {} tiles: white in the picture, and \
                 nothing is known of the ground there\n",
                fetched.missing, fetched.tiles
            );
        }
        answer.code = 0;
    }
    if has_failed {
        answer.code = 2;
    }
    Ok(answer)
}

/// The wait of one call for its photos, which is told once.
pub struct Wait {
    began: Instant,
    is_told: Cell<bool>,
}

impl Wait {
    pub fn begin() -> Wait {
        Wait {
            began: Instant::now(),
            is_told: Cell::new(false),
        }
    }
}

/// The year's photo of the footprint and `margin` metres past it, brought to the store without a
/// slot. Whoever waits is told of the tiles that `later` years lack, too.
pub fn fetched(
    job: &Job,
    placed: &Placed,
    year: u32,
    margin: f64,
    Wait { began, is_told }: &Wait,
    later: &[u32],
) -> Result<Fetched, Stop> {
    let (site, frame) = (&placed.in_map, &placed.frame);
    let store = &job.tools.imagery;
    let tell = |left: usize| {
        is_told.set(true);
        let later = later.iter();
        let later = later.map(|year| photo::lacking(site, frame, *year, store, margin));
        (job.say)(Reply::Fetching {
            seconds: u32::try_from(began.elapsed().as_secs()).unwrap_or(u32::MAX),
            left: left + later.sum::<usize>(),
        });
    };
    let caller = photo::Caller {
        gone: job.gone,
        notice: (!is_told.get()).then_some((job.tools.say_after, &tell as &dyn Fn(usize))),
    };
    let with = (&*job.tools.photo_fetch, &job.tools.photo_fetches);
    photo::fetch_tiles(site, frame, year, store, margin, with, caller)?.ok_or(Stop::Gone)
}
