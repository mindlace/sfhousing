//! `photo`: the City's aerial photos of the building.

use std::cell::Cell;
use std::time::Instant;

use sfh_evidence::photo;

use super::times::Stage;
use super::{Answer, Job, Stop};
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
    let with = (&*job.tools.photo_fetch, &job.tools.photo_fetches);
    let mut answer = Answer {
        code: 1,
        ..Answer::default()
    };
    let mut has_failed = false;
    let is_told = Cell::new(false);
    for (k, &year) in years.iter().enumerate() {
        let began = Instant::now();
        let tell = |left: usize| {
            is_told.set(true);
            let later = &years[k + 1..];
            let later = later
                .iter()
                .map(|year| photo::lacking(site, frame, *year, store, margin));
            (job.say)(Reply::Fetching {
                seconds: u32::try_from(began.elapsed().as_secs()).unwrap_or(u32::MAX),
                left: left + later.sum::<usize>(),
            });
        };
        let say_after = job.tools.say_after;
        let caller = photo::Caller {
            gone: job.gone,
            notice: (!is_told.get()).then_some((say_after, &tell as &dyn Fn(usize))),
        };
        let fetched = photo::fetch_tiles(site, frame, year, store, margin, with, caller);
        let fetched = match fetched {
            Ok(fetched) => fetched.ok_or(Stop::Gone)?,
            // the other years' photos are told all the same
            Err(why) => {
                answer.err += &format!("no photo of {year}: {why}\n");
                has_failed = true;
                continue;
            }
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
