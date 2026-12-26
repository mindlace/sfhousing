//! The points read here are the Python's, whose answers pipeline/test/assayer-golden.ts kept.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use serde::Deserialize;
use sfh_evidence::{Ept, SURVEY_URL, Web, cache_root, survey_points};
use sfh_measure::{Frame, Ground, NeighbourInMap, SiteInMap};

const MOST_APART_M: f64 = 0.001;

/// We read to a true 12 m. The Python's reach is a polygon about an outline that was simplified
/// first: on the 62 buildings its edge lies 11.968 to 12.070 m from the footprint.
const REACH_M: f64 = 12.0;
/// The Python may lack only points past this.
const SURE_M: f64 = 11.95;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    bid: String,
    ground_m: f64,
    shift: [f64; 2],
    frame: RequestFrame,
    footprint: Vec<Vec<[f64; 2]>>,
    neighbours: Vec<NeighbourInMap>,
}

#[derive(Deserialize)]
struct RequestFrame {
    origin: [f64; 2],
    angle: f64,
}

/// A building's line of buildings.json.
#[derive(Deserialize)]
struct Building {
    bid: String,
    /// How many points the Python read, and how many of them are noise.
    points: usize,
    noise: usize,
    /// A hundred of the points, evenly spread over their order.
    sample: Vec<[f64; 3]>,
}

/// A side's points and which of them are noise, in the order read.
struct Read {
    xyz: Vec<[f64; 3]>,
    noise: Vec<bool>,
}

fn apart3(a: &[f64; 3], b: &[f64; 3]) -> f64 {
    (0..3).map(|i| (a[i] - b[i]).powi(2)).sum::<f64>().sqrt()
}

/// How two readings of one building compare.
#[derive(Debug, Default)]
struct Matched {
    count: usize,
    /// The largest distance between the two of a pair.
    furthest_m: f64,
    /// How far from the footprint the points lie that only one side has.
    only_ours: Vec<f64>,
    only_theirs: Vec<f64>,
}

/// Pairs the two readings in order. A pair is within 1 mm and has one noise flag, wherever it lies.
/// A point is passed over only when the other side may lack it: ours past `SURE_M`, the Python's
/// past `REACH_M`. Anything else is told as an error.
fn matched(ours: &Read, theirs: &Read, footprint: &Ground) -> Result<Matched, String> {
    let mut found = Matched::default();
    let (mut i, mut j) = (0, 0);
    loop {
        let (our, their) = (ours.xyz.get(i), theirs.xyz.get(j));
        if let (Some(our), Some(their)) = (our, their) {
            let apart = apart3(our, their);
            if apart < MOST_APART_M {
                if ours.noise[i] != theirs.noise[j] {
                    let away = plan_distance(footprint, their);
                    return Err(format!(
                        "noise {} here and {} there: {their:?}, {away:.6} m from the footprint",
                        ours.noise[i], theirs.noise[j]
                    ));
                }
                found.count += 1;
                found.furthest_m = found.furthest_m.max(apart);
                (i, j) = (i + 1, j + 1);
                continue;
            }
        }
        // theirs first: we never have a point past our reach, so it cannot be a later one of ours
        let our_away = our.map(|at| plan_distance(footprint, at));
        let their_away = their.map(|at| plan_distance(footprint, at));
        match (our_away, their_away) {
            (None, None) => return Ok(found),
            (_, Some(away)) if away > REACH_M => {
                found.only_theirs.push(away);
                j += 1;
            }
            (Some(away), _) if away > SURE_M => {
                found.only_ours.push(away);
                i += 1;
            }
            _ => {
                let told = |at: Option<&[f64; 3]>, away: Option<f64>| match (at, away) {
                    (Some(at), Some(away)) => {
                        format!("{at:?}, {away:.6} m from the footprint")
                    }
                    _ => "none left".to_owned(),
                };
                return Err(format!(
                    "after {} matched, a point only here or only there: here (number {i}) {}; \
                     there (number {j}) {}",
                    found.count,
                    told(our, our_away),
                    told(their, their_away)
                ));
            }
        }
    }
}

fn committed() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../golden")
}

/// The shared survey; none, and a line that says so, where it was never downloaded.
fn survey() -> Option<Ept> {
    let cache = cache_root().unwrap().join("ept");
    if !cache.join("ept.json").exists() {
        println!("not run: {} has no ept.json", cache.display());
        return None;
    }
    Some(Ept::open(SURVEY_URL, &cache, Arc::new(Web)).unwrap())
}

fn buildings() -> Vec<Building> {
    serde_json::from_slice(&fs::read(committed().join("buildings.json")).unwrap()).unwrap()
}

/// What is read here for the request in the folder.
fn read(ept: &Ept, folder: &Path) -> (Read, Ground) {
    let bytes = fs::read(folder.join("request.json")).unwrap();
    let asked: Request = serde_json::from_slice(&bytes).unwrap();
    let frame = Frame {
        origin: asked.frame.origin,
        angle_deg: asked.frame.angle,
    };
    let site = SiteInMap {
        bid: asked.bid,
        ground_m: asked.ground_m,
        shift: asked.shift,
        shift_doubted: false,
        origin: asked.frame.origin,
        footprint: asked.footprint,
        neighbours: asked.neighbours,
        lots: vec![],
    };
    let points = survey_points(ept, &site, &frame).unwrap();
    let ours = Read {
        xyz: points.xyz.iter().map(|at| at.map(f64::from)).collect(),
        noise: points.noise,
    };
    (ours, site.in_frame(&frame).footprint)
}

/// What the Python read, whole.
fn golden(folder: &Path) -> Read {
    let bytes = fs::read(folder.join("points.f64")).unwrap();
    let (numbers, rest) = bytes.as_chunks::<8>();
    assert!(rest.is_empty());
    let numbers: Vec<f64> = numbers.iter().map(|b| f64::from_le_bytes(*b)).collect();
    let flags = fs::read(folder.join("noise.u8")).unwrap();
    assert_eq!(numbers.len(), 3 * flags.len());
    Read {
        xyz: numbers.as_chunks::<3>().0.to_vec(),
        noise: flags.iter().map(|flag| *flag == 1).collect(),
    }
}

fn plan_distance(footprint: &Ground, at: &[f64; 3]) -> f64 {
    footprint.distance([at[0], at[1]])
}

/// 12 small buildings against what the repository holds of the Python's answers: the counts and a
/// hundred points each. It shows that the sampled points are read, in their order and within 1 mm,
/// and that the counts of points and of noise can be the Python's. It cannot show a difference
/// between two samples that leaves the counts in their brackets, nor which points are noise, nor
/// that the Python had none past 12 m (it had none for these twelve): `all_sixty` does.
#[test]
fn twelve_small_buildings() {
    let Some(ept) = survey() else { return };
    let small: Vec<Building> = buildings()
        .into_iter()
        .filter(|building| committed().join(&building.bid).exists())
        .collect();
    assert_eq!(small.len(), 12);
    for building in small {
        let bid = &building.bid;
        let (ours, footprint) = read(&ept, &committed().join(bid));
        let mut left = ours.xyz.iter();
        for theirs in &building.sample {
            assert!(
                plan_distance(&footprint, theirs) > REACH_M
                    || left.any(|at| apart3(at, theirs) < MOST_APART_M),
                "{bid}: no point at {theirs:?}, or not in its place"
            );
        }
        let (mut sure, mut sure_noise, mut noise) = (0, 0, 0);
        for (at, noisy) in ours.xyz.iter().zip(&ours.noise) {
            let is_sure = plan_distance(&footprint, at) <= SURE_M;
            sure += usize::from(is_sure);
            sure_noise += usize::from(is_sure && *noisy);
            noise += usize::from(*noisy);
        }
        assert!(
            (sure..=ours.xyz.len()).contains(&building.points)
                && (sure_noise..=noise).contains(&building.noise),
            "{bid}: {sure} to {} points and {sure_noise} to {noise} noise here, {} and {} there",
            ours.xyz.len(),
            building.points,
            building.noise
        );
    }
}

/// Every point of the sixty buildings, and of the two whose footprints are joined from several.
#[test]
#[ignore = "reads 62 buildings, and the Python's answers from assayer-golden in the shared cache"]
fn all_sixty() {
    let ept = survey().expect("the shared survey");
    let all = buildings();
    assert_eq!(all.len(), 62);
    let mut total = Matched::default();
    let mut differ = Vec::new();
    for Building { bid, points, .. } in all {
        let folder = cache_root().unwrap().join("assayer-golden").join(&bid);
        let started = Instant::now();
        let (ours, footprint) = read(&ept, &folder);
        let took = started.elapsed().as_millis();
        let theirs = golden(&folder);
        assert_eq!(theirs.xyz.len(), points, "{bid}");
        match matched(&ours, &theirs, &footprint) {
            Ok(one) => {
                println!(
                    "{bid}: {} matched, {:.7} m apart at most, {} only here, {} only there, \
                     {took} ms",
                    one.count,
                    one.furthest_m,
                    one.only_ours.len(),
                    one.only_theirs.len()
                );
                total.count += one.count;
                total.furthest_m = total.furthest_m.max(one.furthest_m);
                total.only_ours.extend(one.only_ours);
                total.only_theirs.extend(one.only_theirs);
            }
            Err(why) => differ.push(format!("{bid}: {why}")),
        }
    }
    let nearest = |distances: &[f64]| distances.iter().copied().fold(f64::INFINITY, f64::min);
    println!(
        "{} matched, {} m apart at most; {} only here, the nearest at {} m; {} only there, the \
         nearest at {} m",
        total.count,
        total.furthest_m,
        total.only_ours.len(),
        nearest(&total.only_ours),
        total.only_theirs.len(),
        nearest(&total.only_theirs)
    );
    assert!(differ.is_empty(), "{differ:#?}");
}

/// A 10 m square, and points `past` metres east of it.
fn square() -> Ground {
    Ground::from_rings(&[vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]]])
}

fn made(past: &[f64]) -> Read {
    Read {
        xyz: past
            .iter()
            .map(|metres| [10.0 + metres, 5.0, 1.0])
            .collect(),
        noise: vec![false; past.len()],
    }
}

fn compared(ours: &Read, theirs: &Read) -> Result<Matched, String> {
    matched(ours, theirs, &square())
}

#[test]
fn the_same_points_match() {
    let found = compared(&made(&[1.0, 5.0, 11.99]), &made(&[1.0, 5.0005, 11.99])).unwrap();
    assert_eq!(found.count, 3);
    assert!((found.furthest_m - 0.0005).abs() < 1e-9);
    assert!(found.only_ours.is_empty() && found.only_theirs.is_empty());
}

#[test]
fn a_point_missing_in_the_middle_fails_on_either_side() {
    let (whole, less) = (made(&[1.0, 5.0, 9.0]), made(&[1.0, 9.0]));
    let why = compared(&whole, &less).unwrap_err();
    assert!(
        why.contains("here (number 1) [15.0, 5.0, 1.0], 5.000000 m"),
        "{why}"
    );
    let why = compared(&less, &whole).unwrap_err();
    assert!(
        why.contains("there (number 1) [15.0, 5.0, 1.0], 5.000000 m"),
        "{why}"
    );
}

#[test]
fn a_point_missing_at_the_end_fails_on_either_side() {
    let (whole, less) = (made(&[1.0, 5.0]), made(&[1.0]));
    assert!(compared(&whole, &less).is_err());
    assert!(compared(&less, &whole).is_err());
}

#[test]
fn another_order_fails() {
    assert!(compared(&made(&[1.0, 5.0]), &made(&[5.0, 1.0])).is_err());
}

#[test]
fn a_flipped_noise_flag_fails_even_at_the_edge() {
    for past in [5.0, 11.99] {
        let mut flipped = made(&[1.0, past]);
        flipped.noise[1] = true;
        let why = compared(&made(&[1.0, past]), &flipped).unwrap_err();
        assert!(why.contains("noise"), "{why}");
    }
}

#[test]
fn a_point_2_mm_off_fails_even_at_the_edge() {
    for past in [5.0, 11.97] {
        assert!(compared(&made(&[1.0, past]), &made(&[1.0, past + 0.002])).is_err());
    }
}

#[test]
fn an_extra_at_the_edge_passes_here_and_fails_there() {
    let (whole, less) = (made(&[1.0, 11.96, 5.0]), made(&[1.0, 5.0]));
    let found = compared(&whole, &less).unwrap();
    assert_eq!((found.count, found.only_ours.len()), (2, 1));
    assert!((found.only_ours[0] - 11.96).abs() < 1e-6);
    assert!(compared(&less, &whole).is_err());
}

#[test]
fn an_extra_past_our_reach_passes_there() {
    // side by side with one of ours, whichever comes first
    for theirs in [[1.0, 12.03, 5.0], [12.03, 1.0, 5.0], [1.0, 5.0, 12.03]] {
        let found = compared(&made(&[1.0, 11.96, 5.0]), &made(&theirs)).unwrap();
        assert_eq!(found.count, 2);
        assert_eq!((found.only_ours.len(), found.only_theirs.len()), (1, 1));
    }
}
