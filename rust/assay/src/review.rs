//! A review's packet: what the server found, which it hands to the client, and the text and the
//! file for programs that the client makes of it. Neither tells an error of the model or of the
//! plain shape as a number: whoever judged by those was often wrong.

use std::collections::BTreeMap;
use std::fmt::Write;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sfh_measure::PatchKind;

use crate::jev::{Named, Service, excuses, name_patch, share_told};
use crate::{Error, Result};

pub const TEXT_FILE: &str = "review.txt";
pub const DATA_FILE: &str = "review.json";
/// The photos of a packet. The patches are shown on the first: it is of the survey's year.
pub const YEARS: [u32; 2] = [2023, 2025];
/// How many places are asked about at once.
const AT_ONCE: usize = 10;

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
    /// The building's own, which --as hides.
    #[serde(default)]
    name: Option<String>,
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

/// What a verdict takes of a packet's file for programs (`data`): `Packet` in
/// pipeline/assayer/review-file.ts.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Packet {
    bid: String,
    evidence: String,
    hashes: Hashes,
    patches: Vec<PacketPatch>,
    #[serde(default)]
    stand_in: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PacketPatch {
    kind: String,
    area_m2: f64,
    bounds: [f64; 4],
    /// Whether it was to be asked what stands there.
    asked: bool,
    excused: bool,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    named: Option<Named>,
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
    /// Whether it is to be asked what stands there: the points are the higher by the review's
    /// limit, and there is a photo.
    pub asked: bool,
    /// The answer, which the client adds.
    #[serde(default)]
    pub named: Option<Named>,
    /// Whether its ground is a neighbour's on the map, and whose.
    pub on_neighbours_ground: bool,
    pub neighbour: Option<String>,
}

/// A kind of place as a packet and a review name it.
pub fn kind_name(kind: PatchKind) -> &'static str {
    match kind {
        PatchKind::Missing => "missing",
        PatchKind::Extra => "extra",
        PatchKind::NoPoints => "no-points",
        PatchKind::OnNeighbour => "on-neighbour",
        PatchKind::Whose => "whose",
    }
}

/// A size or a place as a packet and a review keep it.
pub fn hundredths(metres: f64) -> f64 {
    // no -0
    (metres * 100.0).round() / 100.0 + 0.0
}

impl Apart {
    /// Whether what the points show there is no part of a building. Only a place that was to be
    /// asked about can be: where the model is the higher, nothing excuses it.
    fn is_excused(&self) -> bool {
        self.asked && self.named.as_ref().is_some_and(excuses)
    }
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
    /// Which of the two shapes the map draws, and why: none under a name.
    pub drawn: Option<String>,
    /// The years whose photo is there.
    pub photos: Vec<u32>,
    /// Whether something on this machine was asked in Jev's place, which the client adds.
    #[serde(default)]
    pub stand_in: bool,
}

/// What became of the places that were to be asked about.
#[derive(Debug, PartialEq)]
pub enum Asking {
    /// Each has its answer, or there was none to ask about.
    Done,
    NoKey,
    /// Some have none, and the first reason.
    Failed(String),
}

/// Asks what stands at each place where the points are the higher, then writes the packet's text and
/// its data beside the pictures; the data last, so that a folder that has it is whole. `found` is
/// the server's.
pub fn write(found: &str, service: &Service) -> Result<(PathBuf, Asking)> {
    let mut found: Found = serde_json::from_str(found)
        .map_err(|why| Error::new(format!("the packet cannot be read: {why}")))?;
    let asking = found.ask(service);
    let path = found.folder.join(TEXT_FILE);
    fs::write(&path, found.text()).map_err(Error::at(&path))?;
    let data = serde_json::to_string_pretty(&found.data()).map_err(Error::new)?;
    write_whole(&found.folder.join(DATA_FILE), &(data + "\n"))?;
    Ok((found.folder, asking))
}

/// Writes the file beside its name and renames it, so that no one reads half of it.
fn write_whole(path: &Path, text: &str) -> Result<()> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let beside = path.with_file_name(format!(".{name}.{}", std::process::id()));
    let written = fs::write(&beside, text).and_then(|()| fs::rename(&beside, path));
    written.map_err(|why| {
        let _ = fs::remove_file(&beside);
        Error::at(path)(why)
    })
}

/// Whether a packet has a file of that name, which an earlier one may have left. A name that only
/// looks like one is a person's own.
pub fn is_of_packet(name: &str) -> bool {
    let is_patch = |rest: &str| {
        let number = rest
            .strip_suffix("-survey.png")
            .or_else(|| rest.strip_suffix("-aerial.png"));
        number.is_some_and(|number| {
            number.bytes().all(|c| c.is_ascii_digit())
                && !number.is_empty()
                && !number.starts_with('0')
        })
    };
    [TEXT_FILE, DATA_FILE, "sheet.png", "street.png", "round.png"].contains(&name)
        || YEARS.iter().any(|year| name == format!("photo-{year}.png"))
        || name.strip_prefix("patch-").is_some_and(is_patch)
}

/// Takes the files of an earlier packet away, and nothing else that is in the folder.
pub fn clear(folder: &Path) -> Result<()> {
    let entries = match fs::read_dir(folder) {
        Err(why) if why.kind() == ErrorKind::NotFound => return Ok(()),
        entries => entries.map_err(Error::at(folder))?,
    };
    for entry in entries {
        let entry = entry.map_err(Error::at(folder))?;
        let is_folder = entry.file_type().is_ok_and(|kind| kind.is_dir());
        if !is_folder && is_of_packet(&entry.file_name().to_string_lossy()) {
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
    /// Asks about each place of its own, some at once. One without an answer stays unexplained.
    fn ask(&mut self, service: &Service) -> Asking {
        let all = self.patches.iter().enumerate();
        let places: Vec<usize> = all.filter(|(_, of)| of.asked).map(|(k, _)| k).collect();
        if places.is_empty() {
            return Asking::Done;
        }
        if service.key.is_none() {
            return Asking::NoKey;
        }
        self.stand_in = service.is_stand_in;
        let ask = |place: usize| {
            let [aerial, survey] = ["aerial", "survey"].map(|of| {
                let path = self.folder.join(format!("patch-{}-{of}.png", place + 1));
                fs::read(&path).map_err(|why| format!("{}: {why}", path.display()))
            });
            name_patch(service, &aerial?, &survey?)
        };
        let next = AtomicUsize::new(0);
        let answers = Mutex::new(Vec::new());
        thread::scope(|scope| {
            for _ in 0..AT_ONCE.min(places.len()) {
                scope.spawn(|| {
                    while let Some(place) = places.get(next.fetch_add(1, Ordering::Relaxed)) {
                        let answer = ask(*place);
                        answers
                            .lock()
                            .expect("no asker panics")
                            .push((*place, answer));
                    }
                });
            }
        });
        let mut answers = answers.into_inner().expect("no asker panics");
        answers.sort_by_key(|(place, _)| *place);
        let mut failed = Vec::new();
        for (place, answer) in answers {
            match answer {
                Ok(named) => self.patches[place].named = Some(named),
                Err(why) => failed.push(why),
            }
        }
        match failed.first() {
            None => Asking::Done,
            Some(why) => Asking::Failed(format!(
                "{} of {} places not asked: {why}",
                failed.len(),
                places.len()
            )),
        }
    }

    /// `Packet` for programs: the ids are in it whatever the name.
    fn data(&self) -> Value {
        let patches = self.patches.iter().map(|patch| {
            let mut told = json!({
                "kind": patch.kind,
                "narrow": patch.narrow,
                "areaM2": patch.area_m2,
                "surveyTopM": patch.survey_top_m,
                "modelTopM": patch.model_top_m,
                "bounds": patch.bounds,
                "asked": patch.asked,
                "excused": patch.is_excused(),
            });
            if let Some(named) = &patch.named {
                told["named"] = json!(named);
            }
            told
        });
        let mut data = json!({
            "bid": self.bid,
            "evidence": "lidar",
            "hashes": self.held.hashes,
            "patches": patches.collect::<Vec<Value>>(),
            "walls_off": self.walls_off,
            "shared": self.shared,
        });
        if self.stand_in {
            data["standIn"] = json!(true);
        }
        data
    }

    fn text(&self) -> String {
        let label = self.name.as_ref().unwrap_or(&self.bid);
        let is_unseen = self.unseen > MOSTLY;
        let mut out = format!("REVIEW of {label}\n\n");
        self.write_places(&mut out);
        if is_unseen {
            let of_photo = if self.photos.contains(&2025) {
                "the photo of 2025 and "
            } else {
                ""
            };
            // under a name the reader has no more of the sources than that
            let of_sources = if self.name.is_some() {
                "the kinds of the maker's sources are what there is to settle it"
            } else {
                "the sources settle it"
            };
            out += &format!(
                "\nTHE POINTS SHOW LITTLE OF THIS MODEL: over {:.0}% of its ground they have not \
                 half of its height. Either the building is newer than the survey of 2023, or the \
                 model is drawn too high: {of_photo}{of_sources}. Only if one of these shows the \
                 building as newer do the places marked EXTRA not tell against the model.\n",
                (100.0 * self.unseen).floor()
            );
            if self.patches.iter().any(Apart::is_excused) {
                out += "A place that is excused below had a tree or the like in 2023: that says \
                        nothing for the model there.\n";
            }
            self.write_own(&mut out);
        }
        self.write_patches(&mut out);
        self.write_walls(&mut out);
        self.write_past(&mut out);
        self.write_shared(&mut out);
        let outside = self.held.outside.iter();
        let outside: Vec<String> = outside
            .map(|of| self.without_name(&format!("{}: {}", of.part, of.why)))
            .collect();
        section(
            &mut out,
            "Parts that the maker says stand outside the building's ground, and why",
            &outside,
        );
        if !is_unseen {
            self.write_own(&mut out);
        }
        if let Some(why) = &self.unmeasured {
            section(&mut out, "Not measured", std::slice::from_ref(why));
        }
        match &self.name {
            Some(name) => self.without_ids(&out, name),
            None => out,
        }
    }

    /// What the maker says of the model. Under a name the sources are left out, whose addresses and
    /// titles tell the building; of one that the points show little of, their kinds are told.
    fn write_own(&self, out: &mut String) {
        section(out, "What the model's maker guessed", &self.guesses());
        if self.name.is_none() {
            section(out, "The maker's sources", &self.held.sources);
        } else if self.unseen > MOSTLY {
            let mut kinds: Vec<String> = Vec::new();
            for kind in self.held.sources.iter().map(|source| kind_of(source)) {
                if !kinds.contains(&kind) {
                    kinds.push(kind);
                }
            }
            section(out, "The kinds of the maker's sources", &kinds);
        }
    }

    fn write_places(&self, out: &mut String) {
        // no -0
        let angle = self.angle_deg.round() + 0.0;
        *out += &format!(
            "Places are in the building's own frame, in metres: +x points {angle:.0} degrees \
             anticlockwise from east, and z is over its ground. The points are of the laser \
             survey of 2023.\n\
             street.png  the points, the model and the plain shape, which a program made from \
             the same points, from the four sides\n\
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
        if let (Some(drawn), None) = (&self.drawn, &self.name) {
            *out += &format!("{drawn}\n");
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
            let answer = match &patch.named {
                _ if !patch.asked => String::new(),
                None => ": unexplained, not asked".to_owned(),
                Some(Named { what, share }) => {
                    let is = if patch.is_excused() {
                        "excused"
                    } else {
                        "unexplained"
                    };
                    let what = what.replace('_', " ");
                    format!(": {is}, {what} ({})", share_told(*share))
                }
            };
            let _ = writeln!(
                out,
                "{}  {}{narrow} {:.0} m2: tops, m: {points}, {model}; {}{whose}{answer}",
                k + 1,
                title(&patch.kind),
                patch.area_m2,
                ground(patch.bounds),
            );
        }
        if self.patches.is_empty() {
            *out += "none large enough to number\n";
        }
        *out += "A band along a wall under about 2 m wide gets no number, however long it is. Look \
                 along the walls for a long red or blue band on the right map of sheet.png (survey \
                 less model; under the other map where the building is wide): red where the points \
                 are the higher, blue where the model is\n";
        if self.patches.iter().any(|patch| patch.asked) {
            *out += "Where the points are the higher, an image model was shown the place's two \
                     pictures and asked what fills it. excused: a tree, a bridge or freeway, or a \
                     crane, ship or vehicle, with the share of the answer that is on it, 0.70 or \
                     more. An excuse is for the points there and no more: the building under them \
                     may still be wrong. unexplained: anything else, and it is for you to say\n";
        }
        if self.stand_in {
            *out += "The answers are not Jev's: something on this machine stood in for it \
                     (SFH_ASSAY_JEV_PORT)\n";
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
            let value = value.unwrap_or_default();
            self.without_name(&format!("{}{value}: {}", guess.what, guess.why))
        };
        self.held.guesses.iter().map(told).collect()
    }

    /// The maker's words with the packet's name in place of the building's own, where it has one. A
    /// name of common words is told from them by its capitals.
    fn without_name(&self, text: &str) -> String {
        let (Some(name), Some(own)) = (&self.name, &self.held.name) else {
            return text.to_owned();
        };
        let mut out = String::with_capacity(text.len());
        let mut from = 0;
        for (at, _) in text.match_indices(own.as_str()) {
            let end = at + own.len();
            let is_in_word = text[..at].ends_with(char::is_alphanumeric)
                || text[end..].starts_with(char::is_alphanumeric);
            if !is_in_word {
                out += &text[from..at];
                out += name;
                from = end;
            }
        }
        out + &text[from..]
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

/// What a source is, with the years it names, and nothing by which it could be found.
fn kind_of(source: &str) -> String {
    let lower = source.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| lower.contains(word));
    let words: Vec<&str> = lower.split(|c: char| !c.is_alphanumeric()).collect();
    let has_word = |of: &[&str]| words.iter().any(|word| of.contains(word));
    let kind = if has(&[
        "aerial",
        "photo",
        "imagery",
        "commons.wikimedia",
        ".jpg",
        ".jpeg",
        ".png",
    ]) {
        "photo"
    } else if has(&["lidar"]) {
        "survey"
    } else if has_word(&["plan", "plans", "drawing", "drawings"]) {
        "plans"
    } else if has(&["sf.gov", "sfgov", "sfplanning"])
        || has_word(&["permit", "permits", "record", "records", "assessor"])
    {
        "City record"
    } else if has(&["openstreetmap"]) {
        "map"
    } else if has(&["http:", "https:"]) {
        "web page"
    } else {
        "other"
    };
    let years = years_of(source);
    if years.is_empty() {
        kind.to_owned()
    } else {
        format!("{kind} ({})", years.join(", "))
    }
}

/// The years in a text, without the numbers of streets: 2001 Union Street.
fn years_of(text: &str) -> Vec<&str> {
    let mut years = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find(|c: char| c.is_ascii_digit()) {
        let digits = &rest[start..];
        let end = digits.find(|c: char| !c.is_ascii_digit());
        let (number, after) = digits.split_at(end.unwrap_or(digits.len()));
        let is_year = number.len() == 4 && ("1850"..="2029").contains(&number);
        let next = after.trim_start_matches([' ', '_', '-']);
        let is_street = next.len() < after.len() && next.starts_with(char::is_uppercase);
        if is_year && !is_street && !years.contains(&number) {
            years.push(number);
        }
        rest = after;
    }
    years
}

/// The letters by which people shorten an id.
const SHORT: usize = 8;

/// A lot's id: seven digits, and a letter after some.
fn is_lot(word: &str) -> bool {
    let digits = word.trim_end_matches(|c: char| c.is_ascii_uppercase());
    digits.len() == 7 && word.len() <= 8 && digits.bytes().all(|c| c.is_ascii_digit())
}

/// A building's id: one made from the City's number or for a piece of a roof, or an Overture id,
/// whole or its first letters.
fn is_id(word: &str) -> bool {
    let is_made = |start: &str, len: usize, is_of: fn(&u8) -> bool| {
        let rest = word.strip_prefix(start);
        rest.is_some_and(|rest| rest.len() == len && rest.bytes().all(|c| is_of(&c)))
    };
    if is_made("city-", 7, u8::is_ascii_digit) || is_made("piece-", 8, u8::is_ascii_hexdigit) {
        return true;
    }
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
                guesses: vec![
                    guess("the shed", "427bb0ab has one on 3571/014"),
                    guess("the door", "84cd9308 and 3571015 have one on Pine Street"),
                ],
                sources: vec!["a plan of 3571014 and 3571015, by 84cd9308".into()],
                name: Some("Four Winds Hall".into()),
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
            drawn: Some("The map draws the model: made".into()),
            photos: vec![2023],
            stand_in: false,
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
        let door = "the door: neighbour 1 and another lot have one on Pine Street\n";
        assert!(text.contains(door), "{text}");
        for id in ["427bb0ab", "3571", "84cd9308"] {
            assert!(!text.contains(id), "{id}: {text}");
        }
        assert!(found().text().contains(&format!("REVIEW of {BID}\n")));
        // which of the two is drawn could sway who judges them
        assert!(!text.contains("map draws"), "{text}");
        assert!(found().text().contains("\nThe map draws the model: made\n"));
        // for programs the id stays
        assert_eq!(named.data()["bid"], BID);
    }

    #[test]
    fn a_name_stands_for_an_id_made_from_the_citys_numbers() {
        let why = "city-0143795 by piece-0a1b2c3d, city-0999999 and piece-12345678, a city-block";
        let named = Found {
            bid: "city-0143795".into(),
            name: Some("case-01".into()),
            neighbours: vec!["piece-0a1b2c3d".into()],
            held: Held {
                guesses: vec![Guess {
                    what: "the shed".into(),
                    value: None,
                    why: why.into(),
                }],
                ..found().held
            },
            ..found()
        };
        let text = named.text();
        let told = "the shed: case-01 by neighbour 1, another building and another building, \
            a city-block\n";
        assert!(text.contains(told), "{text}");
    }

    fn apart(survey: f64, asked: bool, named: Option<(&str, f64)>) -> Apart {
        Apart {
            kind: "missing".into(),
            narrow: false,
            area_m2: 34.2,
            survey_top_m: Some(survey),
            model_top_m: 0.0,
            bounds: [1.0, 2.0, 3.0, 4.0],
            asked,
            named: named.map(|(what, share)| Named {
                what: what.to_owned(),
                share,
            }),
            on_neighbours_ground: false,
            neighbour: None,
        }
    }

    #[test]
    fn a_place_is_told_with_what_stands_there() {
        let of = |patches| Found { patches, ..found() };
        let told = of(vec![
            apart(14.2, true, Some(("tree", 0.97))),
            apart(9.0, true, Some(("roof", 0.8))),
            apart(8.0, true, None),
            apart(1.0, false, None),
            // an answer to what was not asked excuses nothing
            apart(1.0, false, Some(("tree", 1.0))),
        ]);
        let text = told.text();
        let line = "1  MISSING 34 m2: tops, m: points 14.2, no model; x 1.0 to 3.0, y 2.0 to 4.0";
        for line in [
            &format!("{line}: excused, tree (0.97)\n"),
            "to 4.0: unexplained, roof (0.80)\n",
            "to 4.0: unexplained, not asked\n",
            "to 4.0\n",
            "An excuse is for the points there and no more",
        ] {
            assert!(text.contains(line), "{line}: {text}");
        }
        let data = told.data();
        let excused: Vec<bool> = data["patches"]
            .as_array()
            .unwrap()
            .iter()
            .map(|patch| patch["excused"].as_bool().unwrap())
            .collect();
        assert_eq!(excused, [true, false, false, false, false]);
        assert_eq!(
            data["patches"][0]["named"],
            json!({ "what": "tree", "share": 0.97 })
        );
        assert!(data["patches"][2].get("named").is_none());
        let none = of(vec![apart(1.0, false, None)]).text();
        assert!(!none.contains("excuse"), "{none}");
    }

    #[test]
    fn a_share_is_never_told_as_more_than_it_is() {
        for (share, told) in [
            (0.697, "unexplained, tree (0.69)"),
            (0.699999, "unexplained, tree (0.69)"),
            (0.7, "excused, tree (0.70)"),
            (0.999, "excused, tree (0.99)"),
            (1.0, "excused, tree (1.00)"),
            // times 100 these two are a little under and a little over
            (0.29, "unexplained, tree (0.29)"),
            (0.55, "unexplained, tree (0.55)"),
            (0.0, "unexplained, tree (0.00)"),
        ] {
            let patches = vec![apart(9.0, true, Some(("tree", share)))];
            let text = Found { patches, ..found() }.text();
            assert!(text.contains(told), "{told}: {text}");
        }
    }

    #[test]
    fn every_packet_tells_of_the_bands_that_get_no_number() {
        for patches in [vec![], vec![apart(9.0, false, None)]] {
            let text = Found { patches, ..found() }.text();
            assert!(
                text.contains("A band along a wall under about 2 m wide gets no number"),
                "{text}"
            );
            assert!(text.contains("long red or blue band on the right map of sheet.png"));
        }
        let none = found().text();
        assert!(none.contains("none large enough to number\n"), "{none}");
    }

    #[test]
    fn a_tree_over_a_newer_building_says_nothing_for_the_model() {
        let newer = |named| Found {
            unseen: 0.97,
            patches: vec![apart(9.0, true, Some(named))],
            ..found()
        };
        let told = "A place that is excused below had a tree or the like in 2023: that says \
                    nothing for the model there";
        let text = newer(("tree", 0.9)).text();
        assert!(text.contains(told), "{text}");
        assert!(!newer(("roof", 0.9)).text().contains(told));
    }

    #[test]
    fn a_name_hides_the_sources_and_the_buildings_own_name() {
        let mut named = Found {
            name: Some("case-01".into()),
            ..found()
        };
        let guess = &mut named.held.guesses[0];
        guess.what = "the wing of Four Winds Hall".into();
        guess.value = Some("as Four Winds Hall's front".into());
        guess.why = "Four Winds Hallway is another, and the four winds hall is a word".into();
        named.held.outside = vec![Outside {
            part: "Four Winds Hall, canopy".into(),
            why: "Four Winds Hall has it over Pine Street".into(),
        }];
        let text = named.text();
        for line in [
            "the wing of case-01 (as case-01's front): Four Winds Hallway is another, and the four \
             winds hall is a word\n",
            "case-01, canopy: case-01 has it over Pine Street\n",
        ] {
            assert!(text.contains(line), "{line}: {text}");
        }
        assert!(
            !text.contains("source") && !text.contains("a plan"),
            "{text}"
        );
        let plain = Found {
            name: None,
            ..named
        };
        let plain = plain.text();
        assert!(plain.contains("Four Winds Hall, canopy: "), "{plain}");
        assert!(plain.contains("a plan of 3571014 and 3571015, by 84cd9308\n"));
    }

    #[test]
    fn of_a_newer_building_a_name_leaves_the_kinds_and_years_of_the_sources() {
        let mut named = Found {
            name: Some("case-01".into()),
            unseen: 0.97,
            ..found()
        };
        let sources = [
            "LiDAR",
            "City aerial p2025_rgb8cm",
            "City building permit 202102124635",
            "City planning record 2021-000947PRJ",
            "https://www.sf.gov/news-160-homes-at-730-stanyan (eight storeys)",
            "https://commons.wikimedia.org/wiki/File:2001_Union_Street_2019.jpg by Someone",
            "https://architect.example/project/600-7th-street/",
            "the architect's plans of 2022, 600 7th Street",
            "https://www.openstreetmap.org/way/20192020",
            "City aerial p2025",
            "a neighbour's word",
        ];
        named.held.sources = sources.map(str::to_owned).to_vec();
        let text = named.text();
        let (_, told) = text
            .split_once("\nThe kinds of the maker's sources\n")
            .unwrap();
        let told = told.split("\n\n").next().unwrap();
        let kinds = [
            "survey",
            "photo (2025)",
            "City record",
            "City record (2021)",
            "photo (2019)",
            "web page",
            "plans (2022)",
            "map",
            "other",
        ];
        assert_eq!(told, kinds.join("\n"));
        let plain = Found {
            name: None,
            ..named
        };
        assert!(plain.text().contains(&sources.join("\n")));
    }

    #[test]
    fn a_model_far_too_high_is_not_excused_as_a_newer_building() {
        let newer = Found {
            unseen: 0.97,
            photos: vec![2023, 2025],
            ..found()
        };
        let text = newer.text();
        for told in [
            "Either the building is newer than the survey of 2023, or the model is drawn too high",
            "the photo of 2025 and the sources settle it",
            "Only if one of these shows the building as newer",
        ] {
            assert!(text.contains(told), "{told}: {text}");
        }
        assert!(!text.contains("it is likely newer"), "{text}");
        let named = |photos: &[u32]| {
            let photos = photos.to_vec();
            let name = Some("case-01".into());
            Found {
                name,
                photos,
                ..newer.clone()
            }
            .text()
        };
        let both = named(&[2023, 2025]);
        let told = "the photo of 2025 and the kinds of the maker's sources are what there is to \
                    settle it";
        assert!(both.contains(told), "{both}");
        let one = named(&[2023]);
        let told = "too high: the kinds of the maker's sources are what there is to settle it";
        assert!(one.contains(told), "{one}");
        let without = Found {
            photos: vec![2023],
            ..newer.clone()
        };
        assert!(!without.text().contains("photo of 2025"));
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
            "patch-0-survey.png",
            "patch-01-survey.png",
            "patch-+1-survey.png",
            "patch-1-survey copy.png",
            "photo-1.png",
            "photo-2024.png",
            "photo-02023.png",
            "slices.png",
            "a.txt",
        ] {
            assert!(!is_of_packet(name), "{name}");
        }
    }
}
