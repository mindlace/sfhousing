//! The errors, the support and the printed score are those of the Python before this, whose answers
//! the goldens keep (docs/dev/assayer.md).

mod golden;

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::time::Instant;

use golden::{committed, lines, mesh, request, survey};
use serde::Deserialize;
use sfh_evidence::{Ept, cache_root, survey_points};
use sfh_measure::{Cloud, Measured, SIDES, plan_outline, score_report};

const ERROR_LIMIT_M: f64 = 0.02;
const SUPPORT_LIMIT_M: f64 = 0.05;
const SILENT_LIMIT: f64 = 0.03;
/// The walls' offsets by side: off a corner two walls are as near, and shapely takes the one its tree
/// comes to, where this code takes the first. And of a large building every nth wall point is asked,
/// so one point more is another sample. With the first wall taken there too, on our grid and mask,
/// every offset that was over 5 cm off is ours. `Odd` says how many a run may have.
const OFFSET_LIMIT_M: f64 = 0.3;
/// Two offsets over 5 cm apart are odd; they are printed to 1 cm.
const OFFSET_NEAR_M: f64 = 0.0501;
/// All a run's offsets together: more would be a bias.
const OFFSET_MEAN_LIMIT_M: f64 = 0.01;
/// A patch over this is in both texts; the least that is told is 4 m2.
const SURE_PATCH_M2: f64 = 6.0;
/// The report names no more patches than this.
const MOST_PATCHES: usize = 10;
/// Most buildings off the same way would shift every score, however little.
const MEAN_LIMIT_M: f64 = 0.001;

/// A row of offsets by its heights, and in it a side's number as we print it.
type Moved = HashMap<String, HashMap<String, String>>;

/// The offsets by side that are not the Python's, by building: it took the points of a terrace
/// beside its parapet for a wall's, and `side_offsets` leaves them out. Made by running the report
/// with that rule and without it: the numbers that moved by over 5 cm, or were told in one alone.
/// No other line of a report moved. `score.txt` stays what the Python answered.
fn moved_offsets() -> HashMap<String, Moved> {
    let path = committed().join("moved-offsets.json");
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

/// The Python's text with the moved numbers in place of its own.
fn with_moved(text: &str, moved: &Moved) -> String {
    let mut taken = 0;
    let mut by_side = false;
    let mut lines = Vec::new();
    for line in text.lines() {
        by_side = line.starts_with("  z range") || by_side && !line.is_empty();
        let mut words: Vec<&str> = line.split_whitespace().collect();
        let row = (by_side && words.len() == 3 + SIDES.len()).then(|| words[..3].join(" "));
        let Some(numbers) = row.and_then(|row| moved.get(&row)) else {
            lines.push(line.to_owned());
            continue;
        };
        for (word, side) in words[3..].iter_mut().zip(SIDES) {
            if let Some(number) = numbers.get(side) {
                *word = number;
                taken += 1;
            }
        }
        lines.push(words.join(" "));
    }
    let count: usize = moved.values().map(HashMap::len).sum();
    assert_eq!(taken, count, "a moved offset has no place");
    lines.join("\n")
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

/// How many of a run's offsets by side may be odd.
struct Odd {
    /// Told in one text, and "." for too few points in the other.
    alone: usize,
    /// Over `OFFSET_NEAR_M` apart.
    far: usize,
}

/// The walls' offsets by side of a run's texts.
#[derive(Default)]
struct Offsets {
    alone: usize,
    /// Ours less theirs, where both tell one.
    apart: Vec<f64>,
}

impl Offsets {
    /// Why they are not the Python's, taken together.
    fn faults(&self, most: &Odd) -> Vec<String> {
        let count = self.apart.len();
        let far = self.apart.iter().filter(|by| !within(**by, OFFSET_NEAR_M));
        let far = far.count();
        let mean = self.apart.iter().sum::<f64>() / count as f64;
        println!(
            "offsets by side: {count} in both, {} in one alone, {far} over 5 cm apart, \
             mean {mean:+.5}",
            self.alone
        );
        let mut faults = Vec::new();
        if self.alone > most.alone {
            faults.push(format!("{} offsets in one text alone", self.alone));
        }
        if far > most.far {
            faults.push(format!("{far} offsets over 5 cm apart"));
        }
        if !within(mean, OFFSET_MEAN_LIMIT_M) {
            faults.push(format!("offsets {mean:+.4} off on the whole"));
        }
        faults
    }
}

/// Whether a difference is within the limit; one that is no number is not.
fn within(by: f64, limit: f64) -> bool {
    by.abs() <= limit
}

/// Where the two texts differ by more than numbers may. The offsets by side are added to `offsets`.
fn text_differences(ours: &str, theirs: &str, offsets: &mut Offsets) -> Vec<String> {
    let is_patch = |line: &&str| line.starts_with("  MISSING") || line.starts_with("  EXTRA");
    let (our_patches, ours): (Vec<&str>, Vec<&str>) = ours.lines().partition(is_patch);
    let (their_patches, theirs): (Vec<&str>, Vec<&str>) = theirs.lines().partition(is_patch);
    let mut found = Vec::new();
    // one of the two alone may have a patch of just the least size, and then says no "none"
    let count = |lines: &[&str]| lines.iter().filter(|line| line.trim() != "none").count();
    if count(&ours) != count(&theirs) {
        found.push(format!("{} lines, {} there", ours.len(), theirs.len()));
    }
    let mut by_side = false;
    for (our, their) in ours.iter().zip(&theirs) {
        by_side = their.starts_with("  z range") || by_side && !their.is_empty();
        let (a, b) = (words(our), words(their));
        let same = |(a, word): (&String, &String)| match (a.parse::<f64>(), word.parse::<f64>()) {
            (Ok(a), Ok(b)) if by_side && word.contains('.') => {
                offsets.apart.push(a - b);
                within(a - b, OFFSET_LIMIT_M)
            }
            // one point more or less, and an offset of about forty is told or not
            (Ok(_), Err(_)) | (Err(_), Ok(_)) if by_side && (a == "." || word == ".") => {
                offsets.alone += 1;
                true
            }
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
fn measured(
    ept: &Ept,
    folder: &Path,
    building: &Building,
    moved: &Moved,
    offsets: &mut Offsets,
) -> (Vec<Pair>, Vec<String>) {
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
    let theirs = with_moved(&theirs, moved);
    let pairs = pairs(&ours, building);
    let told: Vec<String> = pairs.iter().map(Pair::told).collect();
    println!(
        "| {} | {} | cloud {made} ms, score {took} ms |",
        &building.bid[..8],
        told.join(" | ")
    );
    (pairs, text_differences(&text, &theirs, offsets))
}

/// Every building is measured before any difference fails, so that all of them are told.
fn all_near(buildings: &[Building], folders: &Path, most: &Odd) {
    let Some(ept) = survey() else { return };
    let mut over = Vec::new();
    let mut offsets = Offsets::default();
    let mut apart: Vec<(&str, Vec<f64>)> = Vec::new();
    let (moved, none) = (moved_offsets(), Moved::new());
    for building in buildings {
        let moved = moved.get(&building.bid).unwrap_or(&none);
        let (pairs, texts) = measured(
            &ept,
            &folders.join(&building.bid),
            building,
            moved,
            &mut offsets,
        );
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
    over.extend(offsets.faults(most));
    assert!(over.is_empty(), "over the limit: {over:#?}");
}

#[test]
fn twelve_small_buildings_measure_as_they_did() {
    let small: Vec<Building> = lines::<Building>()
        .into_iter()
        .filter(|building| committed().join(&building.bid).exists())
        .collect();
    assert_eq!(small.len(), 12);
    all_near(&small, &committed(), &Odd { alone: 0, far: 1 });
}

#[test]
#[ignore = "reads 62 buildings, and their models from assayer-golden in the shared cache"]
fn all_sixty_measure_as_they_did() {
    let all: Vec<Building> = lines();
    assert_eq!(all.len(), 62);
    let folders = cache_root().unwrap().join("assayer-golden");
    all_near(&all, &folders, &Odd { alone: 0, far: 15 });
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
