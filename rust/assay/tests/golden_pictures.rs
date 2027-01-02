//! Draws golden buildings, and wrong models of one, into `assayer-golden/pictures` in the shared
//! cache, for a person to look at.

#[path = "../../evidence/tests/golden/mod.rs"]
mod golden;

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use assay::write_png;
use golden::{committed, lines, mesh, request, survey};
use serde::Deserialize;
use sfh_evidence::{cache_root, survey_points};
use sfh_measure::{
    Cloud, LotInMap, Picture, Points, Scene, Site, Triangle, picture_heights, plan_outline, roof,
    round_the_building, sheet, sides, slices, try_report,
};

const LANDMARK: &str = "b9238be3"; // One Bush Plaza
const LARGEST: &str = "4d399567";

#[derive(Deserialize)]
struct Line {
    bid: String,
    points: usize,
}

/// A line of spaces.json.
#[derive(Deserialize)]
struct WithLots {
    bid: String,
    lots: Vec<LotInMap>,
}

/// The pictures of one model, each written under `name`, with the time and size of each.
fn draw(folder: &Path, name: &str, scene: &Scene) {
    let (_, model) = scene.shapes.last().unwrap();
    let tried = try_report(scene.cloud, scene.site, model, false);
    let heights = picture_heights(scene.cloud);
    let pictures: [(&str, &dyn Fn() -> Picture); 5] = [
        ("sheet", &|| {
            sheet(scene, &tried.patches, Some(&tried.offsets))
        }),
        ("slices", &|| slices(scene, &heights, 1.0)),
        ("sides", &|| sides(scene)),
        ("roof", &|| roof(scene, None)),
        ("round", &|| round_the_building(scene)),
    ];
    for (kind, picture) in pictures {
        let start = Instant::now();
        let picture = picture();
        let drawn = start.elapsed();
        let path = folder.join(format!("{name}-{kind}.png"));
        write_png(&path, &picture).unwrap();
        println!(
            "{} {}x{}: drawn in {:.0} ms, written in {:.0} ms, {} KB",
            path.display(),
            picture.width,
            picture.height,
            drawn.as_secs_f64() * 1e3,
            (start.elapsed() - drawn).as_secs_f64() * 1e3,
            fs::metadata(&path).unwrap().len() / 1024
        );
    }
}

/// The model with its corners moved.
fn moved(model: &[Triangle], to: impl Fn([f64; 3]) -> [f64; 3]) -> Vec<Triangle> {
    model.iter().map(|corners| corners.map(&to)).collect()
}

/// The model wrong in four ways: a third of it cut off at +x, its roofs 3 m down or up, all of it
/// 1 m along +x.
fn wrong(model: &[Triangle]) -> [(&'static str, Vec<Triangle>); 4] {
    let xs = || model.iter().flatten().map(|at| at[0]);
    let low = xs().fold(f64::INFINITY, f64::min);
    let high = xs().fold(f64::NEG_INFINITY, f64::max);
    let cut = low + (high - low) * 2.0 / 3.0;
    [
        ("wing-missing", moved(model, |[x, y, z]| [x.min(cut), y, z])),
        (
            "roof-3m-low",
            moved(model, |[x, y, z]| {
                [x, y, if z > 0.5 { (z - 3.0).max(0.5) } else { z }]
            }),
        ),
        (
            "roof-3m-high",
            moved(model, |[x, y, z]| [x, y, if z > 0.5 { z + 3.0 } else { z }]),
        ),
        ("moved-1m", moved(model, |[x, y, z]| [x + 1.0, y, z])),
    ]
}

fn scene<'a>(site: &'a Site, angle_deg: f64, cloud: &'a Cloud) -> Scene<'a> {
    Scene {
        bid: &site.bid,
        angle_deg,
        site,
        cloud,
        shapes: vec![],
    }
}

#[test]
#[ignore = "reads four golden buildings and draws them for a person to look at"]
fn golden_buildings_are_drawn() {
    let Some(ept) = survey() else { return };
    let golden = cache_root().unwrap().join("assayer-golden");
    let folder = golden.join("pictures");
    fs::create_dir_all(&folder).unwrap();
    let mut all: Vec<Line> = lines();
    all.sort_by_key(|line| line.points);
    let named = |start: &str| all.iter().find(|line| line.bid.starts_with(start)).unwrap();
    let median = &all[all.len() / 2].bid;
    let bids = [
        &all[0].bid,
        median,
        &named(LANDMARK).bid,
        &named(LARGEST).bid,
    ];
    let bytes = fs::read(committed().join("spaces.json")).unwrap();
    let lots: Vec<WithLots> = serde_json::from_slice(&bytes).unwrap();
    let only = std::env::var("ONLY").unwrap_or_default();
    for bid in bids.into_iter().filter(|bid| bid.starts_with(&only)) {
        let (mut in_map, frame) = request(&golden.join(bid));
        let own = lots.iter().find(|line| line.bid == *bid).unwrap();
        in_map.lots.clone_from(&own.lots);
        let points: Arc<Points> = Arc::new(survey_points(&ept, &in_map, &frame).unwrap());
        let site = in_map.in_frame(&frame);
        let today = mesh(&golden.join(bid).join("today.bin"));
        let model = mesh(&golden.join(bid).join("model.bin"));
        let start = Instant::now();
        let outlines = [plan_outline(&today), plan_outline(&model)];
        let cloud = Cloud::of(points.clone(), &site, &outlines);
        println!(
            "{bid}: {} points, the cloud in {:.0} ms",
            points.xyz.len(),
            start.elapsed().as_secs_f64() * 1e3
        );
        let mut scene = scene(&site, frame.angle_deg, &cloud);
        scene.shapes = vec![("plain shape", &today), ("model", &model)];
        draw(&folder, &bid[..8], &scene);
        if bid == median {
            for (fault, model) in wrong(&model) {
                let cloud = Cloud::of(points.clone(), &site, &[plan_outline(&model)]);
                let mut scene = self::scene(&site, frame.angle_deg, &cloud);
                scene.shapes = vec![("model", &model)];
                draw(&folder, &format!("{}-{fault}", &bid[..8]), &scene);
            }
        }
    }
}
