//! `look`: one picture of the points and the shape, larger than on the sheet.

use sfh_measure::{Scene, picture_heights, roof, round_the_building, sides, slices};

use super::times::Stage;
use super::words::View;
use super::{Answer, Job, Stop};

pub fn run(job: &Job, building: &str, view: &View, with_today: bool) -> Result<Answer, Stop> {
    let (placed, _turn) = job.placed(building)?;
    let cut = job.model(&placed)?;
    let model = cut.as_ref().map(|cut| &cut.triangles[..]);
    let model = model.filter(|model| !model.is_empty());
    let (cloud, _) = job.cloud(&placed, model)?;
    let today = with_today.then(|| job.today(&placed)).transpose()?;
    let today = today.as_deref().map(|today| ("plain shape", today));
    let scene = Scene {
        bid: &placed.bid,
        angle_deg: placed.frame.angle_deg,
        site: &placed.site,
        cloud: &cloud,
        shapes: today
            .into_iter()
            .chain(model.map(|model| ("model", model)))
            .collect(),
    };
    if matches!(view, View::Slices { half, .. } if *half <= 0.0) {
        return Err(Stop::asked_wrongly("--half has to be over 0"));
    }
    let (name, picture) = job.times.of(Stage::Drawing, || match view {
        View::Slices { heights, half } => {
            let chosen;
            let heights = if heights.is_empty() {
                chosen = picture_heights(&cloud);
                &chosen
            } else {
                heights
            };
            ("slices", slices(&scene, heights, *half))
        }
        View::Sides => ("sides", sides(&scene)),
        View::Roof { above } => ("roof", roof(&scene, *above)),
        View::Solid => ("3d", round_the_building(&scene)),
    });
    let mut out = cut.and_then(|cut| cut.told()).unwrap_or_default();
    out += &job.save(&placed.bid, name, &picture)?;
    Ok(Answer::of(out))
}
