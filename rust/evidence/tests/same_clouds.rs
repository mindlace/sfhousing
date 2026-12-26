//! As many points count here as in the Python, whose numbers pipeline/test/assayer-golden.ts kept.

mod golden;

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use golden::{committed, lines, request, survey};
use serde::Deserialize;
use sfh_evidence::{Ept, cache_root, survey_points};
use sfh_measure::{Cloud, Triangle, plan_outline};

/// The share of the scored points two counts may differ by.
const MOST_DIFFERENCE: f64 = 0.001;

/// A building's line of buildings.json.
#[derive(Deserialize)]
struct Building {
    bid: String,
    /// How many points the Python scored the model on.
    scored: usize,
}

fn mesh(path: &Path) -> Vec<Triangle> {
    let bytes = fs::read(path).unwrap();
    let (numbers, rest) = bytes.as_chunks::<8>();
    assert!(rest.is_empty());
    let numbers: Vec<f64> = numbers.iter().map(|b| f64::from_le_bytes(*b)).collect();
    let (corners, rest) = numbers.as_chunks::<3>();
    assert!(rest.is_empty());
    let (triangles, rest) = corners.as_chunks::<3>();
    assert!(rest.is_empty());
    triangles.to_vec()
}

/// The share by which our count differs from the Python's.
fn difference(ept: &Ept, folder: &Path, building: &Building) -> f64 {
    let (site, frame) = request(folder);
    let points = Arc::new(survey_points(ept, &site, &frame).unwrap());
    let model = mesh(&folder.join("model.bin"));
    let started = Instant::now();
    let cloud = Cloud::of(points, &site.in_frame(&frame), &[plan_outline(&model)]);
    let took = started.elapsed().as_millis();
    let (ours, theirs) = (cloud.scored(), building.scored);
    let share = ours.abs_diff(theirs) as f64 / theirs as f64;
    println!(
        "{}: {ours} of {} points here, {theirs} there, {:.4}% apart, {took} ms",
        building.bid,
        cloud.points.xyz.len(),
        100.0 * share
    );
    share
}

/// Every building is measured before any difference fails, so that all of them are told.
fn all_near(buildings: &[Building], folders: &Path) {
    let ept = survey();
    let Some(ept) = ept else { return };
    let mut furthest = 0.0f64;
    let mut differ = Vec::new();
    for building in buildings {
        let share = difference(&ept, &folders.join(&building.bid), building);
        furthest = furthest.max(share);
        if share > MOST_DIFFERENCE {
            differ.push(&building.bid);
        }
    }
    println!("{:.4}% apart at most", 100.0 * furthest);
    assert!(differ.is_empty(), "over the limit: {differ:?}");
}

#[test]
fn twelve_small_buildings_score_as_many_points() {
    let small: Vec<Building> = lines::<Building>()
        .into_iter()
        .filter(|building| committed().join(&building.bid).exists())
        .collect();
    assert_eq!(small.len(), 12);
    all_near(&small, &committed());
}

#[test]
#[ignore = "reads 62 buildings, and their models from assayer-golden in the shared cache"]
fn all_sixty_score_as_many_points() {
    let all: Vec<Building> = lines();
    assert_eq!(all.len(), 62);
    all_near(&all, &cache_root().unwrap().join("assayer-golden"));
}
