//! `photo`: the City's aerial photos of the building.

use sfh_evidence::photo;

use super::{Answer, Job, Stop};

pub fn run(job: &Job, building: &str, years: &[u32], margin: f64) -> Result<Answer, Stop> {
    if !(0.0..=200.0).contains(&margin) {
        return Err(Stop::asked_wrongly("--margin has to be 0 to 200 m"));
    }
    let (placed, _turn) = job.placed(building)?;
    let tiles = job.work(&placed.bid).join("tiles");
    let fetch = &*job.tools.photo_fetch;
    let mut answer = Answer {
        code: 1,
        ..Answer::default()
    };
    for &year in years {
        let drawn = photo::draw(&placed.in_map, &placed.frame, year, &tiles, margin, fetch);
        match drawn.map_err(Stop::cannot)? {
            Some(picture) => {
                answer.out += &job.save(&placed.bid, &format!("photo-{year}"), &picture)?;
                answer.code = 0;
            }
            None => answer.out += &format!("the City has no {year} photo here\n"),
        }
    }
    Ok(answer)
}
