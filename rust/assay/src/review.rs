//! A review's packet: what the server found, which it hands to the client, and the text and the
//! file for programs that the client makes of it. Nothing in either is an error of the model or of
//! what is drawn today: whoever judged by those was often wrong.

use std::collections::BTreeMap;
use std::fmt::Write;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{Error, Result};

pub const TEXT_FILE: &str = "review.txt";
pub const DATA_FILE: &str = "review.json";

/// `ReviewHashes` in pipeline/lib/towers/review-hashes.ts.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Hashes {
    shape: String,
    outside: String,
    points: String,
}

/// What `review-hold` answers.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Held {
    hashes: Hashes,
    outside: Vec<Outside>,
    guesses: Vec<Guess>,
    sources: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Outside {
    part: String,
    why: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Guess {
    what: String,
    #[serde(default)]
    value: Option<String>,
    why: String,
}

/// A place where the model and the points are apart.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Apart {
    pub kind: String,
    pub narrow: bool,
    pub area_m2: f64,
    pub survey_top_m: Option<f64>,
    pub model_top_m: f64,
    pub bounds: [f64; 4],
    /// Whether the points are the higher and there is a photo.
    pub asked: bool,
    /// Whether its ground is a neighbour's on the map, and whose.
    pub on_neighbours_ground: bool,
    pub neighbour: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallOff {
    pub side: String,
    pub off_m: f64,
    pub length_m: f64,
    pub z: [f64; 2],
    pub bounds: [f64; 4],
    #[serde(skip_serializing_if = "std::ops::Not::not", default)]
    pub by_neighbour: bool,
}

/// The walls of a side that the points say nothing of.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoLine {
    pub side: String,
    pub without: usize,
    pub of: usize,
    pub length_m: f64,
}

/// Ground that another building's shape stands on too.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shared {
    pub bid: String,
    pub file: String,
    pub area_m2: f64,
    pub width_m: f64,
    pub bounds: [f64; 4],
    /// None when one of the two stands over the other.
    pub z: Option<[f64; 2]>,
}

/// The walls that stand past the footprint as it is mapped.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Past {
    /// Mean distance to a point.
    pub away_m: f64,
    /// The share of them with no point near.
    pub silent: f64,
}

/// What the server hands to the client.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Found {
    pub folder: PathBuf,
    pub bid: String,
    /// What stands for the id, when it is not to be told.
    pub name: Option<String>,
    pub lots: Vec<String>,
    /// The ids of the buildings beside it.
    pub neighbours: Vec<String>,
    /// How far +x is anticlockwise from east.
    pub angle_deg: f64,
    pub held: Held,
    pub patches: Vec<Apart>,
    pub walls_off: Vec<WallOff>,
    pub by_side: String,
    pub wall_notes: Vec<String>,
    pub no_line: Vec<NoLine>,
    pub unmeasured: Option<String>,
    pub past: Option<Past>,
    /// The share of the model's ground where the points have not half of its height.
    pub unseen: f64,
    pub shared: Vec<Shared>,
    /// The neighbours' files that could not be read, and so are not among those.
    pub unread: Vec<String>,
    /// What there is to say of the pictures: a year without a photo.
    pub notes: Vec<String>,
    /// The years whose photo is there.
    pub photos: Vec<u32>,
}

/// Writes the packet's text and its data beside the pictures; the data last, so that a folder that
/// has it is whole. `found` is the server's.
pub fn write(found: &str) -> Result<PathBuf> {
    let found: Found = serde_json::from_str(found)
        .map_err(|why| Error::new(format!("the packet cannot be read: {why}")))?;
    let write = |name: &str, text: String| {
        let path = found.folder.join(name);
        fs::write(&path, text).map_err(Error::at(&path))
    };
    write(TEXT_FILE, found.text())?;
    let data = serde_json::to_string_pretty(&found.data()).map_err(Error::new)?;
    write(DATA_FILE, data + "\n")?;
    Ok(found.folder)
}

/// Whether a packet has a file of that name, which an earlier one may have left.
pub fn is_of_packet(name: &str) -> bool {
    let is_numbered = |rest: &str, ends: &[&str]| {
        let end = rest.trim_start_matches(|c: char| c.is_ascii_digit());
        end.len() < rest.len() && ends.contains(&end)
    };
    [TEXT_FILE, DATA_FILE, "sheet.png", "street.png", "round.png"].contains(&name)
        || name
            .strip_prefix("photo-")
            .is_some_and(|rest| is_numbered(rest, &[".png"]))
        || name
            .strip_prefix("patch-")
            .is_some_and(|rest| is_numbered(rest, &["-survey.png", "-aerial.png"]))
}

/// Takes away what an earlier packet left in the folder: it may have had more places.
pub fn clear(folder: &Path) -> Result<()> {
    for entry in fs::read_dir(folder).map_err(Error::at(folder))? {
        let entry = entry.map_err(Error::at(folder))?;
        if is_of_packet(&entry.file_name().to_string_lossy()) {
            fs::remove_file(entry.path()).map_err(Error::at(&entry.path()))?;
        }
    }
    Ok(())
}

/// What a kind of place is, for who did not make the model.
fn meaning(kind: &str) -> &'static str {
    match kind {
        "missing" => {
            "MISSING: the points stand over the model. The model may lack a part; a neighbour's \
             wall, a tree, a car, a canopy, a crane or a tent gives this too"
        }
        "extra" => {
            "EXTRA: the model stands over the points. It may have too much; beams also go through \
             glass, and the survey may be older than the building"
        }
        "no-points" => {
            "NO POINTS: the model has a part where the survey has no point: a photo tells"
        }
        "on-neighbour" => "ON A NEIGHBOUR: the model stands on a neighbour's mapped ground",
        _ => {
            "WHOSE?: the map gives the ground to one building and the heights fit the other: the \
             map or the model is off"
        }
    }
}

fn title(kind: &str) -> &'static str {
    match kind {
        "missing" => "MISSING",
        "extra" => "EXTRA",
        "no-points" => "NO POINTS",
        "on-neighbour" => "ON A NEIGHBOUR",
        _ => "WHOSE?",
    }
}

fn ground([x0, y0, x1, y1]: [f64; 4]) -> String {
    let [x0, y0, x1, y1] = [x0, y0, x1, y1].map(|along| along + 0.0);
    format!("x {x0:.1} to {x1:.1}, y {y0:.1} to {y1:.1}")
}

/// Most of the ground: the points then show the ground, or another building than the model.
const MOSTLY: f64 = 0.5;

impl Found {
    /// `Packet` for programs: the ids are in it whatever the name.
    fn data(&self) -> Value {
        let patches = self.patches.iter().map(|patch| {
            json!({
                "kind": patch.kind,
                "narrow": patch.narrow,
                "areaM2": patch.area_m2,
                "surveyTopM": patch.survey_top_m,
                "modelTopM": patch.model_top_m,
                "bounds": patch.bounds,
                "asked": patch.asked,
                "excused": false,
            })
        });
        json!({
            "bid": self.bid,
            "evidence": "lidar",
            "hashes": self.held.hashes,
            "patches": patches.collect::<Vec<Value>>(),
            "walls_off": self.walls_off,
            "shared": self.shared,
        })
    }

    fn text(&self) -> String {
        let label = self.name.as_ref().unwrap_or(&self.bid);
        let is_unseen = self.unseen > MOSTLY;
        let mut out = format!("REVIEW of {label}\n\n");
        self.write_places(&mut out);
        let own = |out: &mut String| {
            section(out, "What the model's maker guessed", &self.guesses());
            section(out, "The maker's sources", &self.held.sources);
        };
        if is_unseen {
            out += &format!(
                "\nTHE POINTS SHOW LITTLE OF THIS MODEL: over {:.0}% of its ground they have not \
                 half of its height, so they are of the ground or of an older building. Then it is \
                 likely newer than the survey of 2023, and places marked EXTRA do not tell against \
                 it. Judge it by the latest photo, the guesses and the sources.\n",
                (100.0 * self.unseen).floor()
            );
            own(&mut out);
        }
        self.write_patches(&mut out);
        self.write_walls(&mut out);
        self.write_past(&mut out);
        self.write_shared(&mut out);
        let outside = self.held.outside.iter();
        let outside: Vec<String> = outside
            .map(|of| format!("{}: {}", of.part, of.why))
            .collect();
        section(
            &mut out,
            "Parts that the maker says stand outside the building's ground, and why",
            &outside,
        );
        if !is_unseen {
            own(&mut out);
        }
        if let Some(why) = &self.unmeasured {
            section(&mut out, "Not measured", std::slice::from_ref(why));
        }
        match &self.name {
            Some(name) => self.without_ids(&out, name),
            None => out,
        }
    }

    fn write_places(&self, out: &mut String) {
        // no -0
        let angle = self.angle_deg.round() + 0.0;
        *out += &format!(
            "Places are in the building's own frame, in metres: +x points {angle:.0} degrees \
             anticlockwise from east, and z is over its ground. The points are of the laser \
             survey of 2023.\n\
             street.png  the points, the model and what is drawn today, from the four sides\n\
             round.png   the same from above, and the points on the model\n\
             sheet.png   maps of the heights and of where the two are apart, slices, two sides\n"
        );
        for year in &self.photos {
            *out += &format!("photo-{year}.png  the City's aerial photo of {year}\n");
        }
        if !self.patches.is_empty() {
            *out += "patch-<n>-survey.png, patch-<n>-aerial.png  a place where the two are apart, \
                     in a red line, on the points' heights (dark is low, yellow is high) and on \
                     the photo of 2023. A tall roof leans in a photo: there the line is on its \
                     ground. The photo is not of the day of the survey: a tree or a car may be in \
                     one of the two alone\n";
        }
        for note in &self.notes {
            *out += &format!("{note}\n");
        }
    }

    fn write_patches(&self, out: &mut String) {
        *out += "\nPlaces where the model and the points are over 1.5 m apart in height, of 8 m2 \
                 or more, the largest first. Points under 2.5 m where no model is are taken for \
                 the street and its cars\n";
        for (k, patch) in self.patches.iter().enumerate() {
            let narrow = if patch.narrow { " narrow" } else { "" };
            let points = match patch.survey_top_m {
                Some(top) => format!("points {:.1}", top + 0.0),
                None => "no point there".to_owned(),
            };
            let model = if patch.model_top_m == 0.0 {
                "no model".to_owned()
            } else {
                format!("model {:.1}", patch.model_top_m)
            };
            let beside = patch.neighbour.as_deref().unwrap_or("a neighbour");
            let whose = match (patch.kind.as_str(), patch.on_neighbours_ground) {
                ("whose", true) => {
                    format!("; the map gives the ground to {beside}, and the model has it")
                }
                ("whose", false) => format!(
                    "; the map gives the ground to this building, and {beside} is as high or \
                     higher beside it"
                ),
                ("on-neighbour", _) => format!("; the ground is {beside}'s"),
                _ => String::new(),
            };
            let _ = writeln!(
                out,
                "{}  {}{narrow} {:.0} m2: tops, m: {points}, {model}; {}{whose}",
                k + 1,
                title(&patch.kind),
                patch.area_m2,
                ground(patch.bounds),
            );
        }
        if self.patches.is_empty() {
            *out += "none. Narrower or smaller things are not looked for: see the pictures\n";
        }
        let mut kinds: Vec<&str> = Vec::new();
        for patch in &self.patches {
            if !kinds.contains(&patch.kind.as_str()) {
                kinds.push(&patch.kind);
                *out += &format!("  {}\n", meaning(&patch.kind));
            }
        }
    }

    fn write_walls(&self, out: &mut String) {
        *out += "\nWalls: how far the points stand outside the model's (+) or inside (-), m\n";
        for wall in &self.walls_off {
            let by = if wall.by_neighbour {
                "; by a neighbour, so the points may be the neighbour's"
            } else {
                ""
            };
            let [low, high] = wall.z;
            *out += &format!(
                "WALL OFF {} {:+.2} m: {:.1} m long, z {low:.1} to {high:.1}; {}{by}\n",
                wall.side,
                wall.off_m,
                wall.length_m,
                ground(wall.bounds)
            );
        }
        *out += &format!("by side, the middle one: {}\n", self.by_side);
        for note in &self.wall_notes {
            *out += &format!("{note}\n");
        }
        for none in &self.no_line {
            *out += &format!(
                "{}: of {} of {} walls ({:.0} m) the points tell nothing\n",
                none.side, none.without, none.of, none.length_m
            );
        }
        *out += "Nothing told of a wall does not mean that it is right: look at it in the slices \
                 and from the street.\n";
    }

    fn write_past(&self, out: &mut String) {
        let Some(Past { away_m, silent }) = &self.past else {
            return;
        };
        let _ = writeln!(
            out,
            "\nWalls over 1 m past the footprint as it is mapped\n\
             pastSupportM {away_m:.1}: how far the points are from those walls, m. Under about 1 \
             the points bear them out and the map is off; the more it is, the less there is to \
             say that they stand there. {:.0}% of them has no point within 1 m.",
            100.0 * silent
        );
    }

    fn write_shared(&self, out: &mut String) {
        let told = |shared: &Shared| {
            let who = match self.name {
                Some(_) => shared.bid.clone(),
                None => format!("{} ({})", shared.bid, shared.file),
            };
            let up = match shared.z {
                Some([from, to]) => format!("both stand there from z {:.1} to {to:.1}", from + 0.0),
                None => "one stands over the other".to_owned(),
            };
            format!(
                "{who}: {:.1} m2, {:.1} m wide on average; {}; {up}",
                shared.area_m2,
                shared.width_m,
                ground(shared.bounds)
            )
        };
        let mut lines: Vec<String> = self.shared.iter().map(told).collect();
        if !lines.is_empty() {
            lines.push(
                "One of the two is off there, and it may be either; round.png has the \
                        neighbour's shape in purple beside the model"
                    .to_owned(),
            );
        }
        for file in &self.unread {
            let file = if self.name.is_some() {
                "a neighbour's"
            } else {
                file
            };
            lines.push(format!(
                "not held to {file}: the file cannot be read as it is now"
            ));
        }
        section(
            out,
            "Ground that the hand-made shape of a neighbour stands on too",
            &lines,
        );
    }

    fn guesses(&self) -> Vec<String> {
        let told = |guess: &Guess| {
            let value = guess.value.as_ref().map(|value| format!(" ({value})"));
            format!("{}{}: {}", guess.what, value.unwrap_or_default(), guess.why)
        };
        self.held.guesses.iter().map(told).collect()
    }

    /// The text without what would name the building or lead to it: its id and lots become `name`,
    /// a neighbour's id its number, and any other id or lot no more than that it is one.
    fn without_ids(&self, text: &str, name: &str) -> String {
        let mut beside: BTreeMap<&str, String> = BTreeMap::new();
        let first = self.shared.iter().map(|shared| &shared.bid);
        let then = self
            .patches
            .iter()
            .filter_map(|patch| patch.neighbour.as_ref());
        for bid in first.chain(then).chain(&self.neighbours) {
            let next = beside.len() + 1;
            let is_new = !beside.contains_key(bid.as_str());
            if is_new {
                beside.insert(bid, format!("neighbour {next}"));
            }
        }
        let stands_for = |word: &str| {
            let is_of = |bid: &str| word == bid || word.len() == SHORT && bid.starts_with(word);
            if is_of(&self.bid) || self.lots.iter().any(|lot| lot == word) {
                return Some(name.to_owned());
            }
            if let Some((_, number)) = beside.iter().find(|(bid, _)| is_of(bid)) {
                return Some(number.clone());
            }
            if is_lot(word) {
                return Some("another lot".to_owned());
            }
            is_id(word).then(|| "another building".to_owned())
        };
        // as the City writes one, too: 3571/014
        let text = self.lots.iter().fold(text.to_owned(), |text, lot| {
            let Some((block, of)) = lot.split_at_checked(4) else {
                return text;
            };
            ["/", " / ", "-"].iter().fold(text, |text, between| {
                text.replace(&format!("{block}{between}{of}"), name)
            })
        });
        let mut out = String::with_capacity(text.len());
        let mut rest = text.as_str();
        while !rest.is_empty() {
            let is_part = |c: char| c.is_ascii_alphanumeric() || c == '-';
            let end = rest.find(|c| !is_part(c)).unwrap_or(rest.len());
            let (word, after) = rest.split_at(end);
            out += &stands_for(word).unwrap_or_else(|| word.to_owned());
            let next = after.find(is_part).unwrap_or(after.len());
            out += &after[..next];
            rest = &after[next..];
        }
        out
    }
}

/// The letters by which people shorten an id.
const SHORT: usize = 8;

/// A lot's id: seven digits, and a letter after some.
fn is_lot(word: &str) -> bool {
    let digits = word.trim_end_matches(|c: char| c.is_ascii_uppercase());
    digits.len() == 7 && word.len() <= 8 && digits.bytes().all(|c| c.is_ascii_digit())
}

/// A building's id, whole or its first letters.
fn is_id(word: &str) -> bool {
    let parts: Vec<&str> = word.split('-').collect();
    let is_hex = |part: &&str| part.bytes().all(|c| c.is_ascii_hexdigit());
    let is_whole = parts.iter().map(|part| part.len()).eq([8, 4, 4, 4, 12]);
    let has_both =
        word.bytes().any(|c| c.is_ascii_digit()) && word.bytes().any(|c| c.is_ascii_alphabetic());
    parts.iter().all(is_hex) && (is_whole || word.len() == SHORT && has_both)
}

/// A title with a line for each; nothing without any.
fn section(out: &mut String, title: &str, lines: &[String]) {
    if lines.is_empty() {
        return;
    }
    *out += &format!("\n{title}\n");
    for line in lines {
        *out += &format!("{line}\n");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BID: &str = "427bb0ab-ebb1-47ef-a757-fbf107ca7415";
    const BESIDE: &str = "84cd9308-0000-4000-8000-000000000000";

    fn found() -> Found {
        let guess = |what: &str, why: &str| Guess {
            what: what.into(),
            value: None,
            why: why.into(),
        };
        let hash = || "0".repeat(64);
        Found {
            folder: "/packets/one".into(),
            bid: BID.into(),
            name: None,
            lots: vec!["3571014".into()],
            neighbours: vec![BESIDE.into()],
            angle_deg: 9.2,
            held: Held {
                hashes: Hashes {
                    shape: hash(),
                    outside: hash(),
                    points: hash(),
                },
                outside: vec![],
                guesses: vec![guess("the shed", "427bb0ab has one on 3571/014")],
                sources: vec!["a plan of 3571014 and 3571015, by 84cd9308".into()],
            },
            patches: vec![],
            walls_off: vec![],
            by_side: "+x none, -x none, +y none, -y none".into(),
            wall_notes: vec![],
            no_line: vec![],
            unmeasured: None,
            past: None,
            unseen: 0.1,
            shared: vec![],
            unread: vec![],
            notes: vec![],
            photos: vec![2023],
        }
    }

    #[test]
    fn a_name_stands_for_every_id_and_lot() {
        let named = Found {
            name: Some("case-01".into()),
            ..found()
        };
        let text = named.text();
        assert!(text.starts_with("REVIEW of case-01\n"), "{text}");
        assert!(text.contains("the shed: case-01 has one on case-01\n"));
        assert!(text.contains("a plan of case-01 and another lot, by neighbour 1\n"));
        for id in ["427bb0ab", "3571", "84cd9308"] {
            assert!(!text.contains(id), "{id}: {text}");
        }
        assert!(found().text().contains(&format!("REVIEW of {BID}\n")));
        // for programs the id stays
        assert_eq!(named.data()["bid"], BID);
    }

    #[test]
    fn the_guesses_come_first_where_the_points_show_little_of_the_model() {
        let place = |text: &str, line: &str| text.find(line).unwrap_or_else(|| panic!("{text}"));
        let [guess, patches] = ["the shed: ", "\nPlaces where"];
        let seen = found().text();
        assert!(place(&seen, patches) < place(&seen, guess));
        assert!(!seen.contains("THE POINTS SHOW LITTLE"));
        let newer = Found {
            unseen: 0.97,
            ..found()
        };
        let newer = newer.text();
        let told = place(&newer, "THE POINTS SHOW LITTLE OF THIS MODEL: over 97%");
        assert!(told < place(&newer, guess) && place(&newer, guess) < place(&newer, patches));
        assert_eq!(newer.matches(guess).count(), 1);
    }

    #[test]
    fn only_a_packets_own_files_are_cleared() {
        for name in [
            "review.txt",
            "photo-2023.png",
            "patch-12-survey.png",
            "patch-1-aerial.png",
        ] {
            assert!(is_of_packet(name), "{name}");
        }
        for name in [
            "photo.png",
            "patch-survey.png",
            "patch-1-mine.png",
            "slices.png",
            "a.txt",
        ] {
            assert!(!is_of_packet(name), "{name}");
        }
    }
}
