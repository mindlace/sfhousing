//! The errors, the support and the printed score are the Python's, whose answers
//! pipeline/test/assayer-golden.ts kept.

mod golden;

use std::fs;
use std::path::Path;
use std::time::Instant;

use golden::{committed, lines, mesh, request, survey};
use serde::Deserialize;
use sfh_evidence::{Ept, cache_root, survey_points};
use sfh_measure::{Cloud, Measured, plan_outline, score_report};

const ERROR_LIMIT_M: f64 = 0.02;
const SUPPORT_LIMIT_M: f64 = 0.05;
const SILENT_LIMIT: f64 = 0.03;
/// The walls' offsets by side: off a corner two walls are as near, and shapely takes the one its tree
/// comes to, where this code takes the first. And of a large building every nth wall point is asked,
/// so one point more is another sample. With the first wall taken there too, on our grid and mask,
/// every offset that was over 5 cm off is ours.
const OFFSET_LIMIT_M: f64 = 0.3;
/// A patch over this is in both texts; the least that is told is 4 m2.
const SURE_PATCH_M2: f64 = 6.0;
/// Most buildings off the same way would shift every score, however little.
const MEAN_LIMIT_M: f64 = 0.001;

/// A building's line of buildings.json: what the Python measured, with every digit.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Building {
    bid: String,
    wall_m: Option<f64>,
    roof_m: Option<f64>,
    today_wall_m: Option<f64>,
    today_roof_m: Option<f64>,
    past_support_m: Option<f64>,
    past_silent_share: Option<f64>,
}

/// One number of ours and the Python's.
struct Pair {
    what: &'static str,
    ours: Option<f64>,
    theirs: Option<f64>,
    limit: f64,
}

impl Pair {
    /// Ours less theirs; none when neither has a number, infinite when one alone has.
    fn apart(&self) -> Option<f64> {
        match (self.ours, self.theirs) {
            (Some(ours), Some(theirs)) => Some(ours - theirs),
            (None, None) => None,
            _ => Some(f64::INFINITY),
        }
    }

    fn told(&self) -> String {
        let number = |n: Option<f64>| n.map_or("none".to_owned(), |n| format!("{n:.4}"));
        format!("{} | {}", number(self.ours), number(self.theirs))
    }
}

fn pairs(ours: &Measured, theirs: &Building) -> Vec<Pair> {
    let model = ours.versions.model.as_ref().unwrap();
    let today = &ours.versions.today;
    [
        ("today's wall", today.wall_m, theirs.today_wall_m),
        ("today's roof", today.roof_m, theirs.today_roof_m),
        ("wall", model.wall_m, theirs.wall_m),
        ("roof", model.roof_m, theirs.roof_m),
        ("support", ours.past_support_m, theirs.past_support_m),
        ("silent", ours.past_silent_share, theirs.past_silent_share),
    ]
    .map(|(what, ours, theirs)| Pair {
        what,
        ours,
        theirs,
        limit: match what {
            "support" => SUPPORT_LIMIT_M,
            "silent" => SILENT_LIMIT,
            _ => ERROR_LIMIT_M,
        },
    })
    .into()
}

/// The words of a line, a number that touches a word or a sign apart from it.
fn words(line: &str) -> Vec<String> {
    let mut found = vec![String::new()];
    let mut in_number = false;
    for c in line.chars() {
        let is_number = c.is_ascii_digit() || c == '.' && in_number || "+-".contains(c);
        if c.is_whitespace() || is_number != in_number {
            found.push(String::new());
        }
        in_number = is_number;
        if !c.is_whitespace() {
            found.last_mut().unwrap().push(c);
        }
    }
    found.retain(|word| !word.is_empty());
    found
}

/// Where the two texts differ by more than numbers may.
fn text_differences(ours: &str, theirs: &str) -> Vec<String> {
    let is_patch = |line: &&str| line.starts_with("  MISSING") || line.starts_with("  EXTRA");
    let (our_patches, ours): (Vec<&str>, Vec<&str>) = ours.lines().partition(is_patch);
    let (their_patches, theirs): (Vec<&str>, Vec<&str>) = theirs.lines().partition(is_patch);
    let mut found = Vec::new();
    // one of the two alone may have a patch of just the least size, and then says no "none"
    let count = |lines: &[&str]| lines.iter().filter(|line| line.trim() != "none").count();
    if count(&ours) != count(&theirs) {
        found.push(format!("{} lines, {} there", ours.len(), theirs.len()));
    }
    let mut offsets = false;
    for (our, their) in ours.iter().zip(&theirs) {
        offsets = their.starts_with("  z range") || offsets && !their.is_empty();
        let (a, b) = (words(our), words(their));
        let same = |(a, word): (&String, &String)| match (a.parse::<f64>(), word.parse::<f64>()) {
            (Ok(a), Ok(b)) if offsets && word.contains('.') => (a - b).abs() <= OFFSET_LIMIT_M,
            // one point more or less, and an offset of about forty is told or not
            (Ok(_), Err(_)) | (Err(_), Ok(_)) => offsets,
            (Ok(a), Ok(b)) => (a - b).abs() <= allowed(word),
            _ => a == word,
        };
        if a.len() != b.len() || !a.iter().zip(&b).all(same) {
            found.push(format!("ours   {our}\n    theirs {their}"));
        }
    }
    for (whose, these, others) in [
        ("ours", &our_patches, &their_patches),
        ("theirs", &their_patches, &our_patches),
    ] {
        // a list of the ten largest: past that the other may have named another
        let all = others.len() < 10;
        for patch in these.iter().map(|line| Patch::read(line)) {
            let sure = patch.area > SURE_PATCH_M2 && all;
            if sure
                && !others
                    .iter()
                    .any(|other| Patch::read(other).is_near(&patch))
            {
                found.push(format!("only {whose}: {patch:?}"));
            }
        }
    }
    found
}

/// A line of the biggest patches.
#[derive(Debug)]
struct Patch {
    kind: String,
    area: f64,
    volume: f64,
    /// The survey's top, the model's, and the least and most x and y.
    places: Vec<f64>,
}

impl Patch {
    fn read(line: &str) -> Patch {
        let is_part = |c: char| c.is_whitespace() || ",;".contains(c);
        let parts = line.split(is_part);
        let numbers: Vec<f64> = parts.filter_map(|word| word.parse().ok()).collect();
        assert_eq!(numbers.len(), 8, "{line}");
        Patch {
            kind: line.split_whitespace().next().unwrap().to_owned(),
            area: numbers[0],
            volume: numbers[1],
            places: numbers[2..].to_vec(),
        }
    }

    /// Two cells at a side, and a twentieth of the size.
    fn is_near(&self, other: &Patch) -> bool {
        let size = |a: f64, b: f64| (a - b).abs() <= 1.0 + f64::max(a, b) / 20.0;
        let mut places = self.places.iter().zip(&other.places);
        self.kind == other.kind
            && size(self.area, other.area)
            && size(self.volume, other.volume)
            && places.all(|(a, b)| (a - b).abs() <= 0.6)
    }
}

/// How far a number may be off by how many digits are printed: an error's 2 cm and what rounding to
/// two digits adds, a fifth, or a count or a square metre in a hundred.
fn allowed(number: &str) -> f64 {
    match number.split_once('.').map_or(0, |(_, digits)| digits.len()) {
        0 => f64::max(2.0, number.parse::<f64>().unwrap_or(0.0).abs() / 100.0),
        1 => 0.201,
        _ => ERROR_LIMIT_M + 0.0101,
    }
}

/// The building measured here: the number pairs, and where its text is another.
fn measured(ept: &Ept, folder: &Path, building: &Building) -> (Vec<Pair>, Vec<String>) {
    let (site, frame) = request(folder);
    let points = std::sync::Arc::new(survey_points(ept, &site, &frame).unwrap());
    let site = site.in_frame(&frame);
    let [today, model] = ["today.bin", "model.bin"].map(|name| mesh(&folder.join(name)));
    let started = Instant::now();
    let cloud = Cloud::of(points.clone(), &site, &[plan_outline(&model)]);
    let made = started.elapsed().as_millis();
    let (text, ours) = score_report(&cloud, &points, &site, &today, Some(&model));
    let took = started.elapsed().as_millis() - made;
    let theirs = fs::read_to_string(folder.join("score.txt")).unwrap();
    let pairs = pairs(&ours, building);
    let told: Vec<String> = pairs.iter().map(Pair::told).collect();
    println!(
        "| {} | {} | cloud {made} ms, score {took} ms |",
        &building.bid[..8],
        told.join(" | ")
    );
    (pairs, text_differences(&text, &theirs))
}

/// Every building is measured before any difference fails, so that all of them are told.
fn all_near(buildings: &[Building], folders: &Path) {
    let Some(ept) = survey() else { return };
    let mut over = Vec::new();
    let mut apart: Vec<(&str, Vec<f64>)> = Vec::new();
    for building in buildings {
        let (pairs, texts) = measured(&ept, &folders.join(&building.bid), building);
        for text in texts {
            println!("  {text}");
            over.push(format!("{}: the text", building.bid));
        }
        for pair in pairs {
            let Some(by) = pair.apart() else { continue };
            if by.abs() > pair.limit {
                over.push(format!("{}: {} by {by:.4}", building.bid, pair.what));
            }
            match apart.iter_mut().find(|(what, _)| *what == pair.what) {
                Some((_, all)) => all.push(by),
                None => apart.push((pair.what, vec![by])),
            }
        }
    }
    for (what, all) in &apart {
        let count = all.len() as f64;
        let mean = all.iter().sum::<f64>() / count;
        let spread = (all.iter().map(|by| (by - mean).powi(2)).sum::<f64>() / count).sqrt();
        let most = all.iter().fold(0.0f64, |most, by| most.max(by.abs()));
        println!("{what}: {count} numbers, mean {mean:+.5}, spread {spread:.5}, most {most:.5}");
        if mean.abs() > MEAN_LIMIT_M && *what != "support" && *what != "silent" {
            over.push(format!("{what}: {mean:.5} off on the whole"));
        }
    }
    assert!(over.is_empty(), "over the limit: {over:#?}");
}

#[test]
fn twelve_small_buildings_measure_as_they_did() {
    let small: Vec<Building> = lines::<Building>()
        .into_iter()
        .filter(|building| committed().join(&building.bid).exists())
        .collect();
    assert_eq!(small.len(), 12);
    all_near(&small, &committed());
}

#[test]
#[ignore = "reads 62 buildings, and their models from assayer-golden in the shared cache"]
fn all_sixty_measure_as_they_did() {
    let all: Vec<Building> = lines();
    assert_eq!(all.len(), 62);
    all_near(&all, &cache_root().unwrap().join("assayer-golden"));
}
