//! The profiles, the walls and the first drafts are those of the Python before this, whose texts the
//! goldens keep (docs/dev/assayer.md).

mod golden;

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;

use golden::{committed, lines, mesh, request, survey};
use serde::Deserialize;
use sfh_evidence::{Ept, cache_root, survey_points};
use sfh_measure::{Cloud, Frame, WallsAsked, draft, plan_outline, profile_text, walls_text};

/// A place is printed to 0.1 m, so one that is the same to a millimetre can be this far off.
const PLACE_LIMIT_M: f64 = 0.101;
/// Of an area in m2, a count of points or a share in %: this much of it, or one of the last digit.
const SIZE_LIMIT: f64 = 0.005;
/// How far the edges of an outline were allowed to move when it was simplified.
const TOLERANCE_M: f64 = 0.5;
/// How far a corner of one outline may lie from the other's edges. A few cells are in one plan and
/// not in the other (the grids start a fraction of a millimetre apart), and then an outline may turn
/// at another of its corners. Those are as far from an edge as simplifying allows, and few.
const EDGE_LIMIT_M: f64 = TOLERANCE_M + PLACE_LIMIT_M;
/// As the goldens were asked.
const PROFILE_STEP_M: f64 = 6.0;
const WALLS_FROM: f64 = 0.3;
const WALLS_TO: f64 = 0.6;
/// A draft's turn is one of the tenths of a degree at which the walls line up about as well.
const ANGLE_LIMIT_DEG: f64 = 0.101;
/// A draft's side, but for what the turn moves it by.
const SIDE_LIMIT_M: f64 = 0.3;

/// A building's line of buildings.json.
#[derive(Deserialize)]
struct Building {
    bid: String,
}

/// A line of drafts.json: what `angle` of the Python answers.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Drafted {
    angle: f64,
    top_m: f64,
    bounds: [f64; 4],
}

/// How far the numbers of a run were off, and how many corners stood elsewhere on an edge.
#[derive(Debug, Default)]
struct Off {
    place_m: f64,
    /// Square metres, and as a share of the area.
    area_m2: f64,
    area_share: f64,
    /// Points of a count, and the last digit of a share in %.
    count: f64,
    percent: f64,
    corners: usize,
    odd_corners: usize,
    /// From an odd corner to the other outline.
    edge_m: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Kind {
    Place,
    Area,
    Count,
    Percent,
}

/// A line without its numbers, and them.
fn split(line: &str) -> (String, Vec<f64>) {
    let (mut words, mut numbers) = (String::new(), Vec::new());
    let digits = |text: &str| {
        text.find(|c: char| !c.is_ascii_digit())
            .unwrap_or(text.len())
    };
    let mut rest = line;
    while let Some(first) = rest.chars().next() {
        let after = &rest[first.len_utf8()..];
        // the 2 of m2 is no number
        let is_in_word = words.ends_with(|c: char| c.is_ascii_alphabetic());
        if is_in_word || !(first.is_ascii_digit() || first == '-' && digits(after) > 0) {
            words.push(first);
            rest = after;
            continue;
        }
        let mut end = 1 + digits(after);
        // a run is written from..to, and its first dot is no decimal one
        if let Some(decimals) = rest[end..].strip_prefix('.')
            && digits(decimals) > 0
        {
            end += 1 + digits(decimals);
        }
        numbers.push(rest[..end].parse().unwrap());
        words.push('#');
        rest = &rest[end..];
    }
    // columns are as wide as their numbers
    let words: Vec<&str> = words.split_whitespace().collect();
    (words.join(" "), numbers)
}

/// What each number of a line is, by what the line says after it, or as the area of a line of the
/// profile's table.
fn kinds(words: &str) -> Vec<Kind> {
    let is_table = words.starts_with("# #");
    let kind = |(k, next): (usize, &str)| {
        if next.starts_with(" m2") || is_table && k == 1 {
            Kind::Area
        } else if next.starts_with('%') {
            Kind::Percent
        } else if next.starts_with(" wall points") {
            Kind::Count
        } else {
            Kind::Place
        }
    };
    words.split('#').skip(1).enumerate().map(kind).collect()
}

/// Whether a number is the other but for its limit.
fn is_same(ours: f64, theirs: f64, kind: Kind, off: &mut Off) -> bool {
    let by = (ours - theirs).abs();
    match kind {
        Kind::Place => {
            off.place_m = off.place_m.max(by);
            by <= PLACE_LIMIT_M
        }
        Kind::Area => {
            off.area_m2 = off.area_m2.max(by);
            off.area_share = off.area_share.max(by / theirs);
            by <= f64::max(1.0, SIZE_LIMIT * theirs)
        }
        Kind::Count => {
            off.count = off.count.max(by);
            by <= f64::max(1.0, SIZE_LIMIT * theirs)
        }
        Kind::Percent => {
            off.percent = off.percent.max(by);
            by <= f64::max(0.101, SIZE_LIMIT * theirs)
        }
    }
}

/// Metres from the place to the nearest edge of the ring.
fn from_edges(at: [f64; 2], ring: &[[f64; 2]]) -> f64 {
    let next = ring.iter().cycle().skip(1);
    let away = ring.iter().zip(next).map(|(a, b)| {
        let along = [b[0] - a[0], b[1] - a[1]];
        // an edge between two corners told alike has no length
        let square = (along[0].powi(2) + along[1].powi(2)).max(f64::MIN_POSITIVE);
        let share = ((at[0] - a[0]) * along[0] + (at[1] - a[1]) * along[1]) / square;
        let share = share.clamp(0.0, 1.0);
        (at[0] - a[0] - share * along[0]).hypot(at[1] - a[1] - share * along[1])
    });
    away.fold(f64::INFINITY, f64::min)
}

/// Whether two rings of corners are one outline.
fn is_one_outline(ours: &[[f64; 2]], theirs: &[[f64; 2]], off: &mut Off) -> bool {
    let mut is_one = ours.len().abs_diff(theirs.len()) <= 1;
    for (ring, other) in [(ours, theirs), (theirs, ours)] {
        for at in ring {
            off.corners += 1;
            let is_it =
                |corner: &[f64; 2]| (0..2).all(|k| (corner[k] - at[k]).abs() <= PLACE_LIMIT_M);
            if !other.iter().any(is_it) {
                off.odd_corners += 1;
                let away = from_edges(*at, other);
                off.edge_m = off.edge_m.max(away);
                is_one &= away <= EDGE_LIMIT_M;
            }
        }
    }
    is_one
}

/// Where the two texts are not the same lines with the same numbers.
fn text_differences(ours: &str, theirs: &str, off: &mut Off) -> Vec<String> {
    let mut found = Vec::new();
    let (ours, theirs): (Vec<&str>, Vec<&str>) = (ours.lines().collect(), theirs.lines().collect());
    if ours.len() != theirs.len() {
        found.push(format!("{} lines, {} there", ours.len(), theirs.len()));
    }
    let ring = |text: &str| -> Vec<[f64; 2]> { serde_json::from_str(text).unwrap() };
    // an outline's corners apart from what comes before them
    let cut = |line: &str| match line.find("[[") {
        Some(at) => (split(&line[..at]), ring(&line[at..])),
        None => (split(line), vec![]),
    };
    for (our, their) in ours.iter().zip(&theirs) {
        let ((our_words, our_numbers), our_corners) = cut(our);
        let ((words, numbers), corners) = cut(their);
        let mut is_line = our_words == words && is_one_outline(&our_corners, &corners, off);
        for ((a, b), kind) in our_numbers.iter().zip(&numbers).zip(kinds(&words)) {
            is_line &= is_same(*a, *b, kind, off);
        }
        if !is_line {
            found.push(format!("ours   {our}\n    theirs {their}"));
        }
    }
    found
}

/// Where a building's texts and its draft are not the Python's.
fn differences(ept: &Ept, folder: &Path, bid: &str, there: &Drafted, off: &mut Off) -> Vec<String> {
    let (map, frame) = request(folder);
    let points = Arc::new(survey_points(ept, &map, &frame).unwrap());
    let site = map.in_frame(&frame);
    let model = mesh(&folder.join("model.bin"));
    let cloud = Cloud::of(points, &site, &[plan_outline(&model)]);
    let asked = WallsAsked {
        z0: WALLS_FROM * cloud.top,
        z1: WALLS_TO * cloud.top,
        turn_deg: 0.0,
        tolerance_m: TOLERANCE_M,
        all: false,
    };
    let profile = profile_text(bid, frame.angle_deg, &site, &cloud, PROFILE_STEP_M).unwrap();
    let walls = walls_text(&cloud, &asked).unwrap();
    let mut found = Vec::new();
    for (ours, name) in [(profile, "profile.txt"), (walls, "walls.txt")] {
        let theirs = fs::read_to_string(folder.join(name)).unwrap();
        found.extend(text_differences(&ours, &theirs, off));
    }

    let bare = Frame {
        angle_deg: 0.0,
        ..frame
    };
    let points = Arc::new(survey_points(ept, &map, &bare).unwrap());
    let ours = draft(points, &map.in_frame(&bare)).unwrap();
    let turn = (ours.angle - there.angle).abs();
    let furthest = there
        .bounds
        .iter()
        .fold(0.0f64, |most, b| most.max(b.abs()));
    let limit = SIDE_LIMIT_M + turn.to_radians() * furthest;
    let is_side = |(a, b): (&f64, &f64)| (a - b).abs() <= limit;
    if !(turn <= ANGLE_LIMIT_DEG
        && (ours.top_m - there.top_m).abs() <= PLACE_LIMIT_M
        && ours.bounds.iter().zip(&there.bounds).all(is_side))
    {
        let Drafted {
            angle,
            top_m,
            bounds,
        } = there;
        found.push(format!("{ours:?}, there {angle}, {top_m}, {bounds:?}"));
    }
    found
}

/// Every building is compared before any difference fails, so that all of them are told.
fn all_same(buildings: &[Building], folders: &Path, most_odd: usize) {
    let Some(ept) = survey() else { return };
    let drafts = fs::read(committed().join("drafts.json")).unwrap();
    let drafts: HashMap<String, Drafted> = serde_json::from_slice(&drafts).unwrap();
    let (mut off, mut differ) = (Off::default(), Vec::new());
    for Building { bid } in buildings {
        for found in differences(&ept, &folders.join(bid), bid, &drafts[bid], &mut off) {
            differ.push(format!("{bid}: {found}"));
        }
    }
    println!("{off:?}");
    assert!(differ.is_empty(), "{}", differ.join("\n"));
    assert!(off.odd_corners <= most_odd, "{off:?}");
}

#[test]
fn twelve_small_buildings_read_as_they_did() {
    let small: Vec<Building> = lines::<Building>()
        .into_iter()
        .filter(|building| committed().join(&building.bid).exists())
        .collect();
    assert_eq!(small.len(), 12);
    all_same(&small, &committed(), 0);
}

#[test]
#[ignore = "reads 62 buildings, and their models from assayer-golden in the shared cache"]
fn all_sixty_read_as_they_did() {
    let all: Vec<Building> = lines();
    assert_eq!(all.len(), 62);
    let folders = cache_root().unwrap().join("assayer-golden");
    all_same(&all, &folders, 8);
}

#[test]
fn a_line_left_out_or_a_number_moved_is_told() {
    let line = "  x =  -10.9  25.7%  y -22..21, 24..28\n";
    let outline = "  outline 400 m2 [[-10.0, -10.0], [10.0, -10.0], [10.0, 10.0], [-10.0, 10.0]]\n";
    let theirs = format!("z 1 to 2: 900 wall points. Lines (position, extent):\n{line}{outline}");
    let told = |ours: &str| text_differences(ours, &theirs, &mut Off::default()).len();
    assert_eq!(told(&theirs), 0);
    assert_eq!(told(&theirs.replace("-10.9  25.7%", "-10.8  25.6%")), 0);
    assert!(told(&theirs.replace(line, "")) > 0);
    assert!(told(&theirs.replace(outline, "")) > 0);
    for (from, to) in [
        ("-10.9", "-11.4"),
        ("-10.9", "10.9"),
        ("-22..21", "-22..22"),
        (", 24..28", ""),
        ("x = ", "y = "),
        ("400 m2", "404 m2"),
        ("900 wall", "910 wall"),
        ("[10.0, 10.0]", "[10.0, 11.0]"),
        ("[10.0, 10.0], ", ""),
    ] {
        assert_eq!(told(&theirs.replace(from, to)), 1, "{from}, {to}");
    }
    // a corner half a metre off, or one more on an edge, counts against the few a run may have
    for corners in ["[10.0, 10.5]", "[10.0, 0.0], [10.0, 10.0]"] {
        let mut off = Off::default();
        let ours = theirs.replace("[10.0, 10.0]", corners);
        assert!(text_differences(&ours, &theirs, &mut off).is_empty());
        assert!(off.odd_corners > 0, "{corners}");
    }
}
