//! `review`: the packet by which someone who did not make a model judges it. The server measures and
//! draws; the text is written by the client (`crate::review`), which has what this answers.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use sfh_evidence::photo;
use sfh_measure::{
    Picture, REVIEW_LIMITS, Scene, SiteInMap, Triangle, patch_half_m, patch_on_photo,
    patch_on_survey, read_mesh, round_beside, sheet_to_review, street, to_review,
};

use super::photo::{Wait, fetched};
use super::times::Stage;
use super::try_shape::{Meshes, checked_and_read};
use super::{Answer, Job, NO_EVIDENCE, Placed, Stop, within_reach};
use crate::review::{
    Apart, Found, Held, NoLine, Past, Shared, WallOff, YEARS, clear, hundredths, kind_name,
};
use crate::{Ask, Error, write_png};

/// Metres past the footprint on a photo, as `photo` has it.
const MARGIN_M: f64 = 12.0;

/// How many corners each neighbour's shape has.
#[derive(Deserialize)]
struct Beside {
    corners: Vec<usize>,
}

/// What `review-drawn` answers.
#[derive(Deserialize)]
struct Drawn {
    line: String,
}

pub fn run(job: &Job, building: &str, name: Option<&str>) -> Result<Answer, Stop> {
    // whatever stops the review from here on, no earlier packet is left that passes for its own
    let of_name = name.and_then(|name| folder_in_work(job, name));
    of_name.as_deref().map_or(Ok(()), clear)?;
    let found = job.find(building)?;
    let label = name.unwrap_or(&found.bid);
    let folder = folder_in_work(job, label).unwrap_or_else(|| job.work(&found.bid).join("review"));
    clear(&folder)?;
    let Some(file) = job.file(&found)? else {
        let bid = &found.bid;
        let why = format!("{bid} has no shape file: run scripts/assay new {bid}");
        return Err(Stop::asked_wrongly(why));
    };
    let (head, in_map) = job.stand(&found.bid, Some(&file))?;
    let frame = job.frame(head, &in_map)?;
    let (file_name, text) = (file.name.clone(), file.text.text.clone());
    let lots = found.lots;
    let placed = Placed::of(found.bid, Some(file), in_map, frame);
    let label = name.unwrap_or(&placed.bid);

    let ask = Ask::Check {
        towers_dir: job.towers_dir(),
        name: file_name.clone(),
        text: text.clone(),
    };
    let ((checked, bytes), points, turn) = checked_and_read(job, &ask, &placed)?;
    if !checked.ok {
        let bid = &placed.bid;
        let why = format!("{file_name}: it has a fault: scripts/assay try {bid} says why");
        return Err(Stop::cannot(why));
    }
    points?;
    let (held, _) = job.ask::<Held>(&Ask::ReviewHold {
        towers_dir: job.towers_dir(),
        name: file_name.clone(),
        text: text.clone(),
    })?;
    // under a name it is not told: it could sway who judges the two shapes
    let drawn = match name {
        Some(_) => None,
        None => {
            let (Drawn { line }, _) = job.ask(&Ask::ReviewDrawn {
                towers_dir: job.towers_dir(),
                name: file_name.clone(),
                text: text.clone(),
            })?;
            Some(line)
        }
    };
    let meshes = Meshes::of(&bytes, checked.triangles)?;
    let cut = within_reach(&placed.site, meshes.pieces).map_err(Stop::Failed)?;
    let whole = within_reach(&placed.site, meshes.joined).map_err(Stop::Failed)?;
    let (cloud, all) = job.cloud_of_any(&placed, Some(&cut.triangles))?;
    if all.xyz.is_empty() {
        return Err(Stop::cannot_run(format!("{}: {NO_EVIDENCE}", placed.bid)));
    }
    let today = job.today(&placed)?;
    let names = checked.shared.iter().map(|shared| shared.name.clone());
    let beside = neighbours(job, &file_name, &text, names.collect())?;

    let of_model = Scene {
        bid: label,
        angle_deg: placed.frame.angle_deg,
        site: &placed.site,
        cloud: &cloud,
        shapes: vec![("model", &whole.triangles)],
    };
    let both = Scene {
        shapes: vec![("plain shape", &today), ("model", &whole.triangles)],
        ..of_model.clone()
    };
    let told = job.times.of(Stage::Measuring, || {
        to_review(&cloud, &all, &placed.site, &cut.triangles)
    });
    let mut pictures = job.times.of(Stage::Drawing, || {
        let beside: Vec<&[Triangle]> = beside.iter().map(|shape| &shape[..]).collect();
        let mut pictures = vec![
            (
                "sheet".to_owned(),
                sheet_to_review(&of_model, &told.patches, &told.offsets),
            ),
            ("street".to_owned(), street(&both)),
            ("round".to_owned(), round_beside(&both, &beside)),
        ];
        for (k, patch) in told.patches.iter().enumerate() {
            let name = format!("patch-{}-survey", k + 1);
            pictures.push((name, patch_on_survey(&of_model, patch)));
        }
        pictures
    });
    // others may have the slots while the photos come
    drop(turn);

    let of_patches = told.patches.iter();
    let of_patches = of_patches.map(|patch| patch_half_m(&of_model, patch));
    let mut notes: Vec<String> = whole
        .told()
        .map(|line| line.trim().to_owned())
        .into_iter()
        .collect();
    let mut photos = Vec::new();
    let furthest = of_patches.fold(MARGIN_M, f64::max);
    let wait = Wait::begin();
    for (k, year) in YEARS.into_iter().enumerate() {
        let of_year = |margin| fetched(job, &placed, year, margin, &wait, &YEARS[k + 1..]);
        if k == 0 {
            // the patches' pictures reach further than the photo's
            of_year(furthest)?;
        }
        photos.push((year, of_year(MARGIN_M)?));
    }

    let _turn = job.turn(1)?;
    let store = &job.tools.imagery;
    let has_photo = |k: usize| photos[k].1.missing < photos[k].1.tiles;
    job.times.of(Stage::Drawing, || {
        // the photo has the building's name on it
        let named = SiteInMap {
            bid: label.to_owned(),
            ..(*placed.in_map).clone()
        };
        for (k, (year, photo)) in photos.iter().enumerate() {
            if !has_photo(k) {
                notes.push(format!("the City has no {year} photo here"));
                continue;
            }
            if photo.missing > 0 {
                notes.push(format!(
                    "photo-{year}.png is white where the City has no photo of {year}"
                ));
            }
            let picture = photo::draw(&named, &placed.frame, photo, store);
            pictures.push((format!("photo-{year}"), picture));
        }
        if has_photo(0) {
            let photo = photo::colours(&placed.in_map, &placed.frame, YEARS[0], store);
            for (k, patch) in told.patches.iter().enumerate() {
                let name = format!("patch-{}-aerial", k + 1);
                pictures.push((name, patch_on_photo(&of_model, patch, &photo)));
            }
        }
    });

    save(job, &folder, &pictures)?;
    let years = YEARS.into_iter().enumerate();
    let found = Found {
        folder,
        name: name.map(str::to_owned),
        lots,
        neighbours: placed
            .site
            .neighbours
            .iter()
            .map(|beside| beside.bid.clone())
            .collect(),
        angle_deg: placed.frame.angle_deg,
        held,
        patches: told
            .patches
            .iter()
            .map(|patch| Apart {
                kind: kind_name(patch.kind).to_owned(),
                narrow: patch.narrow,
                area_m2: hundredths(patch.area_m2),
                survey_top_m: patch.survey_top.map(hundredths),
                model_top_m: hundredths(patch.model_top),
                bounds: patch.bounds.map(hundredths),
                asked: patch.survey_is_higher(REVIEW_LIMITS.apart_m) && has_photo(0),
                named: None,
                on_neighbours_ground: patch.on_neighbours_ground,
                neighbour: patch.neighbour.clone(),
            })
            .collect(),
        walls_off: told
            .walls_off
            .into_iter()
            .map(|wall| WallOff {
                side: wall.side.to_owned(),
                off_m: wall.off_m,
                length_m: wall.length_m,
                z: wall.z,
                bounds: wall.bounds,
                by_neighbour: wall.by_neighbour,
            })
            .collect(),
        by_side: told.by_side,
        wall_notes: told.notes,
        no_line: told
            .no_line
            .into_iter()
            .map(|none| NoLine {
                side: none.side.to_owned(),
                without: none.without,
                of: none.of,
                length_m: none.length_m,
            })
            .collect(),
        unmeasured: told.unmeasured,
        past: told.past_support.map(|past| Past {
            away_m: hundredths(past.away_m),
            silent: past.silent,
        }),
        unseen: told.unseen,
        shared: checked
            .shared
            .into_iter()
            .map(|shared| Shared {
                bid: shared.bid,
                file: shared.name,
                area_m2: hundredths(shared.m2),
                width_m: hundredths(shared.width_m),
                bounds: shared.bounds.map(hundredths),
                z: shared.heights.map(|ends| ends.map(hundredths)),
            })
            .collect(),
        unread: checked.unread,
        notes,
        drawn,
        photos: years
            .filter(|(k, _)| has_photo(*k))
            .map(|(_, year)| year)
            .collect(),
        stand_in: false,
        bid: placed.bid,
    };
    let out = serde_json::to_string(&found).map_err(Error::new)?;
    Ok(Answer::of(out))
}

/// The packet's folder of that name in the one that `--work` gives.
fn folder_in_work(job: &Job, label: &str) -> Option<PathBuf> {
    let work = job.asked.work.as_ref()?;
    Some(job.request.cwd.join(work).join(label))
}

/// The neighbours' shapes in the frame of the work, none of one that cannot be joined as it is now.
fn neighbours(
    job: &Job,
    name: &str,
    text: &str,
    names: Vec<String>,
) -> Result<Vec<Vec<Triangle>>, Stop> {
    if names.is_empty() {
        return Ok(Vec::new());
    }
    let ask = Ask::ReviewBeside {
        towers_dir: job.towers_dir(),
        name: name.to_owned(),
        text: text.to_owned(),
        names,
    };
    let (Beside { corners }, bytes) = job.ask(&ask)?;
    let all = read_mesh(&bytes).map_err(|why| Stop::Failed(why.to_string()))?;
    let mut rest = &all[..];
    let mut shapes = Vec::new();
    for count in corners {
        let parts = rest.split_at_checked(count / 3);
        let (shape, after) = parts.ok_or_else(|| {
            Stop::Failed("the neighbours' shapes have too few corners".to_owned())
        })?;
        shapes.push(shape.to_vec());
        rest = after;
    }
    shapes.retain(|shape| !shape.is_empty());
    Ok(shapes)
}

/// Writes the pictures where nothing of an earlier packet is left.
fn save(job: &Job, folder: &Path, pictures: &[(String, Picture)]) -> Result<(), Stop> {
    fs::create_dir_all(folder).map_err(Error::at(folder))?;
    clear(folder)?;
    job.times.of(Stage::Drawing, || {
        for (name, picture) in pictures {
            write_png(&folder.join(format!("{name}.png")), picture)?;
        }
        Ok(())
    })
}
