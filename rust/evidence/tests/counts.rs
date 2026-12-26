//! What the hierarchy says of a building's points, held to the points read.

mod golden;

use std::path::Path;

use golden::{committed, lines, request, survey};
use serde::Deserialize;
use sfh_evidence::{cache_root, survey_count, survey_points};

/// A count over the points read costs the line slots that nobody uses.
const MOST_TIMES: f64 = 4.0;

/// A building's line of buildings.json.
#[derive(Deserialize)]
struct Building {
    bid: String,
}

/// Every building is counted before any fails, so that all of them are told.
fn all_counted(buildings: &[Building], folders: &Path) {
    let Some(ept) = survey() else { return };
    let mut wrong = Vec::new();
    for Building { bid } in buildings {
        let (site, frame) = request(&folders.join(bid));
        let count = survey_count(&ept, &site).unwrap();
        let read = survey_points(&ept, &site, &frame).unwrap().xyz.len() as u64;
        let times = count as f64 / read as f64;
        println!("{bid}: {count} counted, {read} read, {times:.2} times");
        if !(1.0..=MOST_TIMES).contains(&times) {
            wrong.push(bid);
        }
    }
    assert!(wrong.is_empty(), "too few or too many: {wrong:?}");
}

#[test]
fn twelve_small_buildings_have_no_more_points_than_are_counted() {
    let small: Vec<Building> = lines::<Building>()
        .into_iter()
        .filter(|building| committed().join(&building.bid).exists())
        .collect();
    assert_eq!(small.len(), 12);
    all_counted(&small, &committed());
}

#[test]
#[ignore = "reads 62 buildings, and what was asked of them from assayer-golden in the shared cache"]
fn all_sixty_have_no_more_points_than_are_counted() {
    let all: Vec<Building> = lines();
    assert_eq!(all.len(), 62);
    all_counted(&all, &cache_root().unwrap().join("assayer-golden"));
}
