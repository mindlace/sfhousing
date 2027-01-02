//! The errors, the support and the printed score are those of the Python before this, whose answers
//! the goldens keep (docs/dev/assayer.md).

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
/// A patch over this is in both texts; the least that is told is 4 m2.
const SURE_PATCH_M2: f64 = 6.0;
/// The report names no more patches than this.
const MOST_PATCHES: usize = 10;
/// Most buildings off the same way would shift every score, however little.
const MEAN_LIMIT_M: f64 = 0.001;

/// The text without its paragraph on the walls: the Python told how far the points stood off by the
/// nearest wall, and `walls` in rust/measure finds each wall's line. The two are not to be compared.
fn without_walls(text: &str) -> String {
    let is_other = |part: &&str| !part.trim_start().starts_with("Walls");
    let parts: Vec<&str> = text.split("\n\n").filter(is_other).collect();
    parts.join("\n\n")
}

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

/// Whether a difference is within the limit; one that is no number is not.
fn within(by: f64, limit: f64) -> bool {
    by.abs() <= limit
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
    for (our, their) in ours.iter().zip(&theirs) {
        let (a, b) = (words(our), words(their));
        let same = |(a, word): (&String, &String)| match (a.parse::<f64>(), word.parse::<f64>()) {
            (Ok(a), Ok(b)) => within(a - b, allowed(word)),
            _ => a == word,
        };
        if a.len() != b.len() || !a.iter().zip(&b).all(same) {
            found.push(format!("ours   {our}\n    theirs {their}"));
        }
    }
    let read = |lines: Vec<&str>| lines.into_iter().map(Patch::read).collect::<Vec<_>>();
    found.extend(patch_differences(&read(our_patches), &read(their_patches)));
    found
}

/// Where our list of patches is not theirs: the largest first, `MOST_PATCHES` at most.
fn patch_differences(ours: &[Patch], theirs: &[Patch]) -> Vec<String> {
    let mut found = Vec::new();
    if ours.len() > MOST_PATCHES || ours.len().abs_diff(theirs.len()) > 1 {
        found.push(format!("{} patches, {} there", ours.len(), theirs.len()));
    }
    if !ours.is_sorted_by(|a, b| a.volume >= b.volume) {
        found.push(format!("not the largest first: {ours:?}"));
    }
    for (whose, these, others) in [("ours", ours, theirs), ("theirs", theirs, ours)] {
        // a full list may leave out what is about as large as its last
        let last = others.get(MOST_PATCHES - 1).map(|patch| patch.volume);
        for patch in these {
            let large =
                last.is_none_or(|last| patch.volume > last && !is_near_size(patch.volume, last));
            let sure = patch.area > SURE_PATCH_M2 && large;
            if sure && !others.iter().any(|other| other.is_near(patch)) {
                found.push(format!("only {whose}: {patch:?}"));
            }
        }
    }
    found
}

/// A line of the biggest patches.
#[derive(Debug, Clone)]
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
        let mut places = self.places.iter().zip(&other.places);
        self.kind == other.kind
            && is_near_size(self.area, other.area)
            && is_near_size(self.volume, other.volume)
            && places.all(|(a, b)| within(a - b, 0.6))
    }
}

fn is_near_size(a: f64, b: f64) -> bool {
    within(a - b, 1.0 + f64::max(a, b) / 20.0)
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
    // the kept texts have the plain shape under its name of then
    let theirs = fs::read_to_string(folder.join("score.txt")).unwrap();
    let theirs = theirs.replacen("\n  today ", "\n  plain ", 1);
    let [text, theirs] = [&text, &theirs].map(|text| without_walls(text));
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
            if !within(by, pair.limit) {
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
        if !within(mean, MEAN_LIMIT_M) && *what != "support" && *what != "silent" {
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
    let folders = cache_root().unwrap().join("assayer-golden");
    all_near(&all, &folders);
}

#[test]
fn a_difference_that_is_no_number_is_over_every_limit() {
    assert!(within(-0.02, 0.02) && !within(0.021, 0.02));
    assert!(!within(f64::NAN, 0.02) && !within(f64::INFINITY, 0.02));
}

/// `count` patches at places of their own, each 10 m3 less than the one before.
fn patches(count: usize) -> Vec<Patch> {
    let patch = |k: usize| {
        let (volume, x) = (500 - 10 * k, 5 * k);
        Patch::read(&format!(
            "  MISSING    20 m2, {volume} m3: LiDAR top 9.0, model top 6.0;  \
             x {x}.0 to {x}.9, y 1.0 to 2.0"
        ))
    };
    (0..count).map(patch).collect()
}

#[test]
fn the_walls_alone_are_left_out() {
    let text = "Plan area\n  z 1\n\nWalls: median\n  +x 1\n\nBiggest patches\n  none";
    assert_eq!(
        without_walls(text),
        "Plan area\n  z 1\n\nBiggest patches\n  none"
    );
}

#[test]
fn a_full_list_of_patches_is_compared_too() {
    let theirs = patches(10);
    assert!(patch_differences(&theirs, &theirs).is_empty());
    // the last are about as large as one left out
    let mut ours = theirs.clone();
    ours[9].places[2] = 99.0;
    assert!(patch_differences(&ours, &theirs).is_empty());
    let mut ours = theirs.clone();
    ours[0].places[2] = 99.0;
    assert_eq!(patch_differences(&ours, &theirs).len(), 2); // one alone in each
}

#[test]
fn patches_have_their_number_and_order() {
    let theirs = patches(10);
    assert!(!patch_differences(&patches(11), &theirs).is_empty());
    assert!(!patch_differences(&theirs[..8], &theirs).is_empty());
    assert!(!patch_differences(&patches(4), &patches(2)).is_empty());
    let mut ours = theirs.clone();
    ours.swap(1, 6);
    assert!(!patch_differences(&ours, &theirs).is_empty());
}
