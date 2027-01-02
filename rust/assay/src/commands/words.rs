//! The words of a command, split into what it takes. The client refuses with this before it starts a
//! server, and the server reads the same words with it.

use std::path::PathBuf;

use serde::Serialize;
use sfh_measure::{Question, WallsAsked};

pub const USAGE: &str = "\
usage: scripts/assay <command> <lot or building id> [--work <dir>]

  try <id> [--all]
                 holds the building's shape file (pipeline/towers/) to the rules and to the LiDAR:
                 its faults, how far its walls and roofs are off, where the two are apart and what
                 to do there, the ground that another shape file stands on too (SHARED GROUND, no
                 fault), and sheet.png. Four places of a kind, with --all every one. Not
                 told: a place under 1.2 m wide, and a strip up to 2 m wide beside a wall of the
                 same height, too much or missing: look at the slices. Exit 1 on a fault
  look <id> slices|sides|roof|3d
                 one picture: slices [--z 5 40 90] [--half 1], roof [--above 100] (only what is
                 higher), 3d [--plain] (with the plain shape, which a
                 program made from the same points)
  ask <id> near|box|height|section ...
                 a question to the LiDAR points, answered in one line of JSON: ask --help. For more
                 than two, ask <id> - reads one a line from the standard input
  profile <id> [--step 6]
                 plan area and extents by height, steps, roof heights. A plan leaves out what is
                 under 2 m wide, and a line under the table says how much that is
  walls <id> <z0> <z1> [--turn deg] [--tol 0.5] [--all]
                 the lines that the wall points gather on between two heights, and the outline. Only
                 points by the outline count, with --all every one. The outline leaves out what is
                 under 2 m wide and is not told under 15 m2; lines at the end say what was left out
  photo <id> [--year 2023] [--margin 12]
                 the City's aerial photos from above, with the footprint: of 2023 and 2025, or of
                 the years of --year. The two tell a tree or a change. The machine keeps their
                 tiles for all buildings; a server fetches the others, 4 at once, whoever asks,
                 and takes a slot only to draw. Exit 1 when the City has none
  review <id>... [--as <name>]
                 a packet for who judges the model and did not make it: a folder of pictures, of
                 the plain shape too, review.txt with the places where the model and the points are
                 1.5 m or more apart and which of the two shapes the map draws, and review.json for
                 programs. --as puts a name in place of the one building's id, lots and own name,
                 does not say what the map draws, and leaves the sources out, or tells their kinds
                 alone where the points show little of the model. It hides no street in a guess, no
                 photo and nothing of review.json. --work holds a folder a building.
                 Exit 1 on a shape with a fault: try says why.
                 Run as jev with-key -- scripts/assay review <id>... it asks Jev, an image model,
                 what stands at each place where the points are the higher: a tree, a bridge or a
                 crane excuses it. Jev gets the place's two pictures and nothing of whose it is.
                 Without a key or an answer the packet is whole, the place not explained, and the
                 exit 2
  verdict <id> draw|fix|unsure|worse --why \"...\" [--by owner]
                 what the reviewer said by the packet of review, written into the shape file with
                 the packet's places and hashes. Only the owner's own word is --by owner. It reads
                 the packet of the building's own folder, or with --work of the folder that review
                 was given or the packet's own. Exit 1, and nothing written, when the shape, its
                 parts outside or the points changed since the packet was made, or an agent's
                 verdict would take the place of one of the owner's that is still in date
  new <id>       a shape file to start from: a box in the building's own frame
  fold <id>      rewrites the shape file as version 3 with its copies as repeats; the same solids
  list [--json]  the buildings still to model, the tallest first
  list <id>      the buildings on a lot, each with its shape file
  score <id>... | --all | --stale [--dry-run]
                 the plain shape and the file's held to the same points: the errors of both, how
                 many points were left out as trees, by the places that a review in date excuses,
                 and which of the two is drawn and why. It is written into the shape file: solids
                 stops on a file whose comparison is out of date. --stale: only those files, each
                 with what changed. --dry-run: writes nothing. Without a shape file it is the plain
                 shape alone. Exit 1 when one cannot be scored
  status         a line for each server that runs: version, pid, memory with its workers, jobs that
                 run, wait and are done, the longest wait, the evidence kept in memory, calls that
                 wait for the City's photos, calls that are answered from memory and that wait for
                 a place there, minutes idle
  stop           ends the server of this worktree's tools

Every place is in the shape file's own frame, in metres, heights over the building's ground; without
a file, in the frame that new gives it. Pictures go to pipeline/.cache/towers/<building id>/, or to
the folder of --work. Exit 0 when it is done, 1 on a fault of the shape or its file, 2 when it is
asked wrongly or cannot run: a building with no LiDAR, a tile that does not come.

At most 6 jobs run at once on the machine, whatever server they ask; the others wait in line.
SFH_ASSAY_JOBS changes the 6 for a server that it starts. ask, walls and profile are none of these
while the server has the building's points in memory. A server ends by itself after 15 minutes with
no request.
";

pub const ASK_USAGE: &str = "\
usage: scripts/assay ask <lot or building id> <question>
       scripts/assay ask <lot or building id> - <<'END'

  near x0 y0 x1 y1 [--within 0.5] [--z z0 z1]
          the points beside a line: how far they are from it, to its left positive (offset), how
          high (zRange) and where along it (alongRange). Give --z: without it the ground and the
          roof are among them
  box x0 y0 z0 x1 y1 z1
          the points in a box, given by its low corner and then its high one: their bounds and
          their heights
  height x y [--radius 0.5]
          the points about a place: the highest and the median
  section z [--half 0.5] [--all]
          the ground of all that is 2 m wide or more and whose top is at height z or over it, as
          rings of corners. It is not a cut: an overhang or a canopy counts in every section
          under it. count: the points within --half
          of z. The largest rings are given; --all gives every ring

Several numbers may stand in one argument, as zsh gives a variable: height \"10 20\".

With - in place of a question, the questions come from the standard input, one a line, as the
words after the id. Empty lines and lines that start with # are passed over. Each has one line of
JSON, in their order; one asked wrongly has {\"asked\": ..., \"error\": ...} there, the rest are
answered, and the exit code is 2. At most 200 a call, in one job: ask so for more than two things.

What an answer means:
  asked   your question said back, a box as its x, y and z from low to high: look there first
  count   the points it rests on. Trees, yards and pavement by the building are among them
  straysLeftOut
          near and box: the lone points there, which no number counts. A stray has under 14 points
          within 0.7 m, itself among them and heights counted a third: an echo off glass, a bird,
          a rail. The pictures draw them. A wall of glass may give nothing else, so a count of 0
          beside strays is no proof that no wall is there
  onNeighbours, neighboursHighest
          the points over a neighbour's ground, which are left out, and the highest of them. A top
          near neighboursHighest is likely the neighbour's: ask again 2 m further in
  lookedAt, reachesPastLookedAt
          the ground that was looked at (x0, y0, x1, y1), and whether you asked for more than that
  withPoints, filled
          a section twice: only where there are points, and with the gaps up to 1 m filled. Read
          filled when shareWithPoints is under about 0.9
  narrowLeftOut
          the m2 of parts under 2 m wide that reach height z and are in neither plan: a wall, a
          fin, a rail. walls with --all gives their lines, near and box their places
  cutOffShare
          the share of the section's edge that lies on the limit of what is looked at, unless points
          show it to be an edge. Such an edge is no wall: the filled plan may go on 1 m past the
          points there
  null    no point tells it
";

/// How a command was asked wrongly, or its help.
#[derive(Debug, PartialEq)]
pub enum Words {
    Asked(Asked),
    Help(&'static str),
}

/// A command and what it works on.
#[derive(Debug, Clone, PartialEq)]
pub struct Asked {
    pub command: Command,
    /// The pictures' folder, when it is not the building's own.
    pub work: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Command {
    Try {
        building: String,
        /// Every patch where the shape and the survey are apart.
        all: bool,
    },
    Look {
        building: String,
        view: View,
        with_today: bool,
    },
    Ask {
        building: String,
        question: Question,
        /// Every ring of a section.
        all: bool,
    },
    /// The questions are on the standard input: `questions` reads them.
    AskEach {
        building: String,
    },
    Profile {
        building: String,
        step: f64,
    },
    Walls {
        building: String,
        walls: WallsAsked,
    },
    Photo {
        building: String,
        years: Vec<u32>,
        margin: f64,
    },
    Fold {
        building: String,
    },
    Review(Review),
    New {
        building: String,
    },
    List {
        building: Option<String>,
        json: bool,
    },
    Score(Score),
    Verdict(Verdict),
}

#[derive(Debug, Clone, PartialEq)]
pub enum View {
    /// No heights are the ones the picture chooses.
    Slices {
        heights: Vec<f64>,
        half: f64,
    },
    Sides,
    Roof {
        above: Option<f64>,
    },
    Solid,
}

/// Of one building; the client asks so for each of several, and writes the text.
#[derive(Debug, Clone, PartialEq)]
pub struct Review {
    pub buildings: Vec<String>,
    /// What stands for the one building's id.
    pub name: Option<String>,
}

/// Of one building; the client asks so for each of several.
#[derive(Debug, Clone, PartialEq)]
pub struct Score {
    /// None are all that have a file.
    pub buildings: Vec<String>,
    pub stale: bool,
    pub dry_run: bool,
    pub part: Part,
}

/// What of a score is asked for. The last two are the client's own words.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Part {
    Whole,
    /// Its last line alone, for one of several.
    Line,
    /// Only why each comparison is out of date, of any number at once; nothing is measured.
    Why,
}

impl Score {
    /// Whether the client asks for each building by itself.
    pub fn is_of_several(&self) -> bool {
        self.stale || (self.part != Part::Why && self.buildings.len() != 1)
    }
}

/// What was said of the building's model.
#[derive(Debug, Clone, PartialEq)]
pub struct Verdict {
    pub building: String,
    pub verdict: Said,
    pub by: Reviewer,
    pub why: String,
    /// The day of who asks, as 2026-12-26: the client's own word, empty before it is added.
    pub date: String,
}

/// `Verdict` in pipeline/lib/towers/review-form.ts.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Said {
    Draw,
    Fix,
    Unsure,
    Worse,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Reviewer {
    Owner,
    Agent,
}

impl Command {
    /// Whether doing it twice is as good as once. `new` and `fold` refuse the file they wrote the
    /// first time; `score` and `verdict` write the same again, or leave a file alone that changed.
    pub fn may_repeat(&self) -> bool {
        !matches!(self, Command::Fold { .. } | Command::New { .. })
    }
}

type Parsed<T> = Result<T, String>;

/// What a flag takes after it.
#[derive(Clone, Copy, PartialEq)]
enum Takes {
    Nothing,
    Folder,
    /// One argument as it is, not empty.
    Text,
    Name,
    Number,
    /// As many as follow, one at least.
    Numbers,
    Years,
}
use Takes::{Folder, Name, Nothing, Number, Numbers, Text, Years};

/// What the command's words say; an error is what to tell whoever asked.
pub fn parse(words: &[String]) -> Parsed<Words> {
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let is_help = |word: &str| ["help", "--help", "-h"].contains(&word);
    let Some((&name, rest)) = words.split_first() else {
        return Err(USAGE.to_owned());
    };
    if is_help(name) {
        let of = rest.first();
        return Ok(Words::Help(if of == Some(&"ask") {
            ASK_USAGE
        } else {
            USAGE
        }));
    }
    let flags: &[(&str, Takes)] = match name {
        "try" => &[("--all", Nothing)],
        "fold" | "new" => &[],
        "look" => &[
            ("--z", Numbers),
            ("--half", Number),
            ("--above", Number),
            ("--plain", Nothing),
        ],
        "ask" => &[
            ("--within", Number),
            ("--z", Numbers),
            ("--radius", Number),
            ("--half", Number),
            ("--all", Nothing),
        ],
        "profile" => &[("--step", Number)],
        "walls" => &[("--turn", Number), ("--tol", Number), ("--all", Nothing)],
        "photo" => &[("--year", Years), ("--margin", Number)],
        "review" => &[("--as", Name)],
        "list" => &[("--json", Nothing)],
        "score" => &[
            ("--all", Nothing),
            ("--stale", Nothing),
            ("--dry-run", Nothing),
            ("--short", Nothing),
            ("--why", Nothing),
        ],
        "verdict" => &[("--why", Text), ("--by", Text), ("--date", Text)],
        _ => return Err(USAGE.to_owned()),
    };
    if rest.iter().any(|word| ["--help", "-h"].contains(word)) {
        return Ok(Words::Help(if name == "ask" { ASK_USAGE } else { USAGE }));
    }
    let mut given = match Given::of(name, rest, flags) {
        Ok(given) => given,
        // it may stand alone, and then there is no building that the word goes with
        Err(_) if name == "list" && rest[0].starts_with("--") => return Err(USAGE.to_owned()),
        Err(why) => return Err(why),
    };
    let work = given.take("--work").map(|folder| PathBuf::from(folder[0]));
    let command = match name {
        "list" => list(&mut given)?,
        "review" => review(&mut given)?,
        "score" => score(&mut given)?,
        "verdict" => verdict(&mut given)?,
        _ => {
            if given.plain.is_empty() {
                return Err(if name == "ask" { ASK_USAGE } else { USAGE }.to_owned());
            }
            let building = given.plain.remove(0).to_owned();
            of_building(name, building, &mut given)?
        }
    };
    given.nothing_is_left()?;
    Ok(Words::Asked(Asked { command, work }))
}

/// A command's words after its name.
struct Given<'a> {
    name: &'a str,
    /// Those that belong to no flag.
    plain: Vec<&'a str>,
    flags: Vec<(&'a str, Vec<&'a str>)>,
}

impl<'a> Given<'a> {
    fn of(name: &'a str, words: &[&'a str], known: &[(&str, Takes)]) -> Parsed<Given<'a>> {
        let mut given = Given {
            name,
            plain: Vec::new(),
            flags: Vec::new(),
        };
        let mut words = words.iter().copied().peekable();
        while let Some(word) = words.next() {
            if !word.starts_with("--") {
                // the first is the building's id, which is never split
                match numbers_in(name, word).filter(|_| !given.plain.is_empty()) {
                    Some(parts) => given.plain.extend(parts),
                    None => given.plain.push(word),
                }
                continue;
            }
            let takes = known.iter().chain(&[("--work", Folder)]);
            let Some((_, takes)) = takes.into_iter().find(|(flag, _)| *flag == word) else {
                return Err(format!("{name} does not take {word}"));
            };
            let mut values = Vec::new();
            if *takes != Nothing {
                let wanted = match takes {
                    Folder => "a folder",
                    Text => "a text",
                    Name => "a name of letters, digits, - and _, 40 at most",
                    Years => "a year",
                    _ => "a number",
                };
                // a text may start as a flag does
                let is_flag = |next: &str| match takes {
                    Text => next == "--work" || known.iter().any(|(flag, _)| *flag == next),
                    _ => next.starts_with("--"),
                };
                match words.next_if(|next| !is_flag(next)) {
                    Some(value) => match takes.values(value) {
                        Some(all) => values.extend(all),
                        None => return Err(format!("{word} wants {wanted}, not {value}")),
                    },
                    None => return Err(format!("{word} wants {wanted}")),
                }
            }
            if matches!(takes, Numbers | Years) {
                while let Some(all) = words.peek().and_then(|next| takes.values(next)) {
                    values.extend(all);
                    words.next();
                }
            }
            given.flags.push((word, values));
        }
        Ok(given)
    }

    /// The last of that flag, with the others of it gone too.
    fn take(&mut self, flag: &str) -> Option<Vec<&'a str>> {
        let found = self
            .flags
            .iter()
            .rfind(|(name, _)| *name == flag)?
            .1
            .clone();
        self.flags.retain(|(name, _)| *name != flag);
        Some(found)
    }

    fn has(&mut self, flag: &str) -> bool {
        self.take(flag).is_some()
    }

    fn numbers(&mut self, flag: &str) -> Vec<f64> {
        let words = self.take(flag).unwrap_or_default();
        words.into_iter().filter_map(number).collect()
    }

    fn number(&mut self, flag: &str, otherwise: f64) -> f64 {
        self.numbers(flag).first().copied().unwrap_or(otherwise)
    }

    /// All the plain words that are left, as that many numbers, which `names` tells apart.
    fn places<const N: usize>(&mut self, what: &str, names: &str) -> Parsed<[f64; N]> {
        let numbers = if N == 1 { "number" } else { "numbers" };
        let count = format!("{N} {numbers} ({names})");
        let words = std::mem::take(&mut self.plain);
        if let Some(word) = words.iter().find(|word| number(word).is_none()) {
            return Err(format!("{what} wants {count}, not {word}"));
        }
        let numbers: Vec<f64> = words.iter().filter_map(|word| number(word)).collect();
        let given = numbers.len();
        numbers
            .try_into()
            .map_err(|_| format!("{what} wants {count}, not {given} of them"))
    }

    fn nothing_is_left(&self) -> Parsed<()> {
        let flags = self.flags.iter().map(|(flag, _)| *flag);
        let left: Vec<&str> = self.plain.iter().copied().chain(flags).collect();
        if left.is_empty() {
            return Ok(());
        }
        Err(format!("{} does not take {}", self.name, left.join(" ")))
    }
}

impl Takes {
    fn has(self, value: &str) -> bool {
        match self {
            Nothing => false,
            Folder => true,
            Text => !value.trim().is_empty(),
            // of a folder too, and printed on the pictures
            Name => {
                let is_plain = |c: char| c.is_ascii_alphanumeric() || "-_".contains(c);
                (1..=MOST_NAME).contains(&value.len()) && value.chars().all(is_plain)
            }
            Number | Numbers => number(value).is_some(),
            Years => value.len() == 4 && value.parse::<u32>().is_ok(),
        }
    }

    /// What one argument gives of it; none when it holds anything else. zsh does not split a
    /// variable, so several numbers may come as one.
    fn values(self, argument: &str) -> Option<Vec<&str>> {
        if [Folder, Text].contains(&self) {
            return self.has(argument).then(|| vec![argument]);
        }
        let values: Vec<&str> = argument.split_whitespace().collect();
        let is_one = [Name, Number].contains(&self);
        let is_right_count = values.len() == 1 || !is_one && !values.is_empty();
        (is_right_count && values.iter().all(|value| self.has(value))).then_some(values)
    }
}

/// Letters in the name of a packet, which the pictures' first line has room for.
const MOST_NAME: usize = 40;

/// The questions of `ask`.
const QUESTIONS: [&str; 4] = ["near", "box", "height", "section"];

/// The parts of an argument of `ask` or `walls` that holds numbers alone, or a question and its
/// numbers.
fn numbers_in<'a>(name: &str, argument: &'a str) -> Option<Vec<&'a str>> {
    if !["ask", "walls"].contains(&name) {
        return None;
    }
    let parts: Vec<&str> = argument.split_whitespace().collect();
    let (first, rest) = parts.split_first()?;
    let is_first = number(first).is_some() || name == "ask" && QUESTIONS.contains(first);
    (is_first && rest.iter().all(|part| number(part).is_some())).then_some(parts)
}

/// A plain number, not one of the words that Rust reads as one.
fn number(word: &str) -> Option<f64> {
    word.parse().ok().filter(|number: &f64| number.is_finite())
}

fn of_building(name: &str, building: String, given: &mut Given) -> Parsed<Command> {
    Ok(match name {
        "try" => Command::Try {
            building,
            all: given.has("--all"),
        },
        "fold" => Command::Fold { building },
        "new" => Command::New { building },
        "look" => look(building, given)?,
        "ask" => ask(building, given)?,
        "profile" => Command::Profile {
            building,
            step: given.number("--step", 6.0),
        },
        "walls" => {
            let [z0, z1] = given.places("walls", "z0 z1")?;
            let walls = WallsAsked {
                z0,
                z1,
                turn_deg: given.number("--turn", 0.0),
                tolerance_m: given.number("--tol", 0.5),
                all: given.has("--all"),
            };
            Command::Walls { building, walls }
        }
        "photo" => {
            let years = given.take("--year").unwrap_or_else(|| vec!["2023", "2025"]);
            Command::Photo {
                building,
                years: years.iter().filter_map(|year| year.parse().ok()).collect(),
                margin: given.number("--margin", 12.0),
            }
        }
        _ => return Err(USAGE.to_owned()),
    })
}

fn look(building: String, given: &mut Given) -> Parsed<Command> {
    const VIEWS: &str = "look wants one of slices, sides, roof, 3d";
    if given.plain.is_empty() {
        return Err(VIEWS.to_owned());
    }
    let view = match given.plain.remove(0) {
        "slices" => View::Slices {
            heights: given.numbers("--z"),
            half: given.number("--half", 1.0),
        },
        "sides" => View::Sides,
        "roof" => View::Roof {
            above: given.numbers("--above").first().copied(),
        },
        "3d" => View::Solid,
        other => return Err(format!("{VIEWS}, not {other}")),
    };
    Ok(Command::Look {
        with_today: view == View::Solid && given.has("--plain"),
        building,
        view,
    })
}

fn ask(building: String, given: &mut Given) -> Parsed<Command> {
    if given.plain.is_empty() {
        return Err(ASK_USAGE.to_owned());
    }
    let kind = given.plain.remove(0);
    if kind == LIST {
        return Ok(Command::AskEach { building });
    }
    let question = match kind {
        "near" => {
            let [x0, y0, x1, y1] = given.places("near", "x0 y0 x1 y1")?;
            let z = match given.numbers("--z")[..] {
                [] => None,
                [low, high] => Some([low, high]),
                _ => return Err("--z wants 2 numbers, the lowest and the highest".to_owned()),
            };
            Question::Near {
                from: [x0, y0],
                to: [x1, y1],
                z,
                within: given.number("--within", 0.5),
            }
        }
        "box" => {
            let [x0, y0, z0, x1, y1, z1] = given.places("box", "x0 y0 z0 x1 y1 z1")?;
            Question::Box {
                low: [x0, y0, z0],
                high: [x1, y1, z1],
            }
        }
        "height" => Question::Height {
            at: given.places("height", "x y")?,
            radius: given.number("--radius", 0.5),
        },
        "section" => {
            let [z] = given.places("section", "z")?;
            Question::Section {
                z,
                half: given.number("--half", 0.5),
            }
        }
        other => {
            return Err(format!(
                "ask wants one of {}, not {other}",
                QUESTIONS.join(", ")
            ));
        }
    };
    Ok(Command::Ask {
        all: matches!(question, Question::Section { .. }) && given.has("--all"),
        building,
        question,
    })
}

/// In place of a question: they are on the standard input.
const LIST: &str = "-";
/// Each is answered in turn while the job holds its slots.
const MOST_QUESTIONS: usize = 200;

/// A line of a list of questions.
#[derive(Debug, PartialEq)]
pub struct Listed {
    pub line: String,
    /// The question, and whether every ring of a section is asked for; or why it is none.
    pub asked: Parsed<(Question, bool)>,
}

/// The questions of a list, one a line, without the empty lines and those that start with `#`.
/// Refused whole when there is none, or too many.
pub fn questions(list: &str) -> Parsed<Vec<Listed>> {
    let lines = list.lines().map(str::trim);
    let lines: Vec<&str> = lines
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .collect();
    match lines.len() {
        0 => Err("no question on the standard input: give one a line".to_owned()),
        1..=MOST_QUESTIONS => Ok(lines.into_iter().map(listed).collect()),
        count => Err(format!(
            "{count} questions, and a call takes {MOST_QUESTIONS} at most: ask in two calls or more"
        )),
    }
}

fn listed(line: &str) -> Listed {
    // read as after an id, which no question turns on
    let words = ["ask", "id"].into_iter().chain(line.split_whitespace());
    let words: Vec<String> = words.map(str::to_owned).collect();
    let none = || {
        Err(format!(
            "ask wants one of {} in each line",
            QUESTIONS.join(", ")
        ))
    };
    let asked = match parse(&words) {
        Ok(Words::Asked(Asked {
            command: Command::Ask { question, all, .. },
            ..
        })) => Ok((question, all)),
        Ok(_) => none(),
        Err(why) if why == ASK_USAGE => none(),
        Err(why) => Err(why),
    };
    Listed {
        line: line.to_owned(),
        asked,
    }
}

fn list(given: &mut Given) -> Parsed<Command> {
    let building = (!given.plain.is_empty()).then(|| given.plain.remove(0).to_owned());
    Ok(Command::List {
        json: building.is_none() && given.has("--json"),
        building,
    })
}

fn score(given: &mut Given) -> Parsed<Command> {
    let plain = std::mem::take(&mut given.plain);
    let buildings: Vec<String> = plain.into_iter().map(str::to_owned).collect();
    let [all, stale, dry_run] = ["--all", "--stale", "--dry-run"].map(|flag| given.has(flag));
    let part = match (given.has("--short"), given.has("--why")) {
        (false, false) => Part::Whole,
        (_, true) => Part::Why,
        (true, false) => Part::Line,
    };
    let is_all_and_some = all && !buildings.is_empty();
    if is_all_and_some || (buildings.is_empty() && !all && !stale && part != Part::Why) {
        return Err(USAGE.to_owned());
    }
    Ok(Command::Score(Score {
        buildings,
        stale,
        dry_run,
        part,
    }))
}

fn verdict(given: &mut Given) -> Parsed<Command> {
    const VERDICTS: &str = "verdict wants one of draw, fix, unsure, worse";
    if given.plain.is_empty() {
        return Err(USAGE.to_owned());
    }
    let building = given.plain.remove(0).to_owned();
    if given.plain.is_empty() {
        return Err(VERDICTS.to_owned());
    }
    let verdict = match given.plain.remove(0) {
        "draw" => Said::Draw,
        "fix" => Said::Fix,
        "unsure" => Said::Unsure,
        "worse" => Said::Worse,
        other => return Err(format!("{VERDICTS}, not {other}")),
    };
    let by = match given.take("--by").map(|by| by[0]) {
        None => Reviewer::Agent,
        Some("owner") => Reviewer::Owner,
        Some(other) => return Err(format!("--by wants owner, not {other}")),
    };
    let why = given.take("--why");
    let why = why.ok_or("verdict wants --why \"...\": what the reviewer saw")?;
    let date = given.take("--date").map_or("", |date| date[0]);
    Ok(Command::Verdict(Verdict {
        building,
        verdict,
        by,
        why: why[0].trim().to_owned(),
        date: date.to_owned(),
    }))
}

fn review(given: &mut Given) -> Parsed<Command> {
    let plain = std::mem::take(&mut given.plain);
    let buildings: Vec<String> = plain.into_iter().map(str::to_owned).collect();
    let name = given.take("--as").map(|name| name[0].to_owned());
    if buildings.is_empty() {
        return Err(USAGE.to_owned());
    }
    if name.is_some() && buildings.len() > 1 {
        let count = buildings.len();
        return Err(format!(
            "--as names one building, and {count} are asked for"
        ));
    }
    Ok(Command::Review(Review { buildings, name }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(words: &str) -> Parsed<Asked> {
        let words: Vec<String> = words.split_whitespace().map(str::to_owned).collect();
        match parse(&words)? {
            Words::Asked(asked) => Ok(asked),
            Words::Help(text) => Err(format!("help: {text}")),
        }
    }

    fn command(words: &str) -> Command {
        parsed(words).unwrap().command
    }

    #[test]
    fn places_may_be_under_0_and_flags_may_stand_anywhere() {
        let near = Command::Ask {
            building: "b1".into(),
            question: Question::Near {
                from: [-10.0, -5.5],
                to: [-10.0, 7.0],
                z: Some([-2.0, 40.0]),
                within: 0.25,
            },
            all: false,
        };
        assert_eq!(
            command("ask b1 near -10 -5.5 -10 7 --z -2 40 --within .25"),
            near
        );
        assert_eq!(
            command("ask --z -2 40 --within .25 b1 near -10 -5.5 -10 7"),
            near
        );
        let view = View::Slices {
            heights: vec![5.0, 40.0, 90.0],
            half: 1.0,
        };
        let look = Command::Look {
            building: "b1".into(),
            view,
            with_today: false,
        };
        assert_eq!(command("look b1 --z 5 40 90 slices"), look);
        let asked = parsed("try b1 --work a/b").unwrap();
        assert_eq!(asked.work, Some("a/b".into()));
    }

    fn asked(words: &[&str]) -> Parsed<Words> {
        let words: Vec<String> = words.iter().map(|word| (*word).to_owned()).collect();
        parse(&words)
    }

    #[test]
    fn numbers_in_one_argument_count_as_many() {
        // zsh gives a variable of several words as one argument
        for (words, apart) in [
            (&["ask", "b1", "height 10 20"][..], "ask b1 height 10 20"),
            (&["ask", "b1", "height", "10 20"], "ask b1 height 10 20"),
            (&["ask", "b1", "height", "-10 20"], "ask b1 height -10 20"),
            (&["ask", "b1", "height", " 10  20 "], "ask b1 height 10 20"),
            (
                &[
                    "ask", "b1", "near", "-1 0", "1 0", "--z", "8 28", "--within", "1",
                ],
                "ask b1 near -1 0 1 0 --z 8 28 --within 1",
            ),
            (
                &["ask", "--z", "-8 28", "b1", "near -1 0 1 0"],
                "ask b1 near -1 0 1 0 --z -8 28",
            ),
            (&["walls", "b1", "2 7"], "walls b1 2 7"),
            (
                &["look", "b1", "slices", "--z", "5 40", "90"],
                "look b1 slices --z 5 40 90",
            ),
        ] {
            assert_eq!(asked(words), parsed(apart).map(Words::Asked), "{words:?}");
        }
    }

    #[test]
    fn ids_and_folders_are_never_split() {
        let Ok(Words::Asked(found)) = asked(&["walls", "b1", "2 7", "--work", "10 20"]) else {
            panic!("refused");
        };
        assert_eq!(found.work, Some("10 20".into()));
        let Ok(Words::Asked(found)) = asked(&["ask", "3 5", "height 1 2", "--work", "my pictures"])
        else {
            panic!("refused");
        };
        assert_eq!(found.work, Some("my pictures".into()));
        assert!(matches!(found.command, Command::Ask { building, .. } if building == "3 5"));
        // what has a word that is no number stays one, and is refused as it was given
        for words in [
            &["ask", "b1", "height", "10 x"][..],
            &["ask", "b1", "--z", "8 x", "height", "1", "2"],
            &["ask", "b1", "tall 10 20"],
            &["look", "b1 3d"],
        ] {
            assert!(asked(words).is_err(), "{words:?}");
        }
        assert_eq!(asked(&["try", "1 2"]), {
            let command = Command::Try {
                building: "1 2".into(),
                all: false,
            };
            Ok(Words::Asked(Asked {
                command,
                work: None,
            }))
        });
        let why = asked(&["ask", "b1", "--radius", "1 2", "height", "1", "2"]).unwrap_err();
        assert!(why.contains("--radius wants a number, not 1 2"), "{why}");
    }

    #[test]
    fn what_is_left_out_has_its_usual_value() {
        assert_eq!(
            command("photo b1"),
            Command::Photo {
                building: "b1".into(),
                years: vec![2023, 2025],
                margin: 12.0,
            }
        );
        assert!(matches!(command("photo b1 --year 2023"),
            Command::Photo { years, .. } if years == [2023]));
        assert_eq!(
            command("walls 3705 5 60"),
            Command::Walls {
                building: "3705".into(),
                walls: WallsAsked {
                    z0: 5.0,
                    z1: 60.0,
                    turn_deg: 0.0,
                    tolerance_m: 0.5,
                    all: false,
                },
            }
        );
    }

    #[test]
    fn a_flag_of_another_question_or_view_is_refused_and_not_passed_over() {
        for (words, why) in [
            (
                "ask b1 box 0 0 0 1 1 1 --radius 2",
                "ask does not take --radius",
            ),
            ("ask b1 near 0 0 1 1 --all", "ask does not take --all"),
            ("ask b1 near 0 0 1 1 --z 5", "--z wants 2 numbers"),
            (
                "ask b1 section 1 2",
                "section wants 1 number (z), not 2 of them",
            ),
            ("look b1 roof --z 5", "look does not take --z"),
            ("look b1 sides --plain", "look does not take --plain"),
            ("look b1 3d --today", "look does not take --today"),
            ("try b1 --work --json", "--work wants a folder"),
            ("score b1 --json", "score does not take --json"),
            (
                "verdict b1 draw --why x --json",
                "verdict does not take --json",
            ),
        ] {
            let found = parsed(words).unwrap_err();
            assert!(found.contains(why), "{words}: {found}");
        }
    }

    #[test]
    fn a_review_is_of_several_buildings_or_of_one_with_a_name() {
        let review = |buildings: &[&str], name: Option<&str>| {
            Command::Review(Review {
                buildings: buildings.iter().map(|id| (*id).to_owned()).collect(),
                name: name.map(str::to_owned),
            })
        };
        assert_eq!(command("review b1 b2"), review(&["b1", "b2"], None));
        let named = review(&["b1"], Some("case-07"));
        assert_eq!(command("review --as case-07 b1"), named);
        for (words, why) in [
            ("review", "usage: scripts/assay"),
            ("review b1 b2 --as one", "--as names one building, and 2"),
            ("review b1 --as ../out", "--as wants a name of letters"),
            ("review b1 --as", "--as wants a name of letters"),
            ("review b1 --all", "review does not take --all"),
        ] {
            let found = parsed(words).unwrap_err();
            assert!(found.contains(why), "{words}: {found}");
        }
    }

    #[test]
    fn a_verdict_is_one_of_four_with_a_why_and_an_agents_unless_it_is_said_to_be_the_owners() {
        let whole = |words: &[&str]| {
            let words: Vec<String> = words.iter().map(|word| (*word).to_owned()).collect();
            parse(&words)
        };
        let of = |verdict, by, why: &str| Verdict {
            building: "b1".into(),
            verdict,
            by,
            why: why.into(),
            date: String::new(),
        };
        let why = " its north wing  is gone\n";
        let words = ["verdict", "b1", "fix", "--why", why, "--work", "a b"];
        let said = Asked {
            command: Command::Verdict(of(Said::Fix, Reviewer::Agent, why.trim())),
            work: Some("a b".into()),
        };
        assert_eq!(whole(&words), Ok(Words::Asked(said)));
        let owners = of(Said::Draw, Reviewer::Owner, "2");
        assert_eq!(
            command("verdict --why 2 --by owner b1 draw"),
            Command::Verdict(owners)
        );
        // a text of a person's own may start as a flag does
        let dashes = [
            "verdict",
            "b1",
            "fix",
            "--why",
            "--- the north wing is gone",
        ];
        let said = of(Said::Fix, Reviewer::Agent, "--- the north wing is gone");
        assert_eq!(
            whole(&dashes),
            Ok(Words::Asked(Asked {
                command: Command::Verdict(said),
                work: None,
            }))
        );
        for (words, why) in [
            (&["verdict"][..], "usage: scripts/assay"),
            (
                &["verdict", "b1", "--why", "x"],
                "verdict wants one of draw, fix, unsure, worse",
            ),
            (
                &["verdict", "b1", "good", "--why", "x"],
                "draw, fix, unsure, worse, not good",
            ),
            (&["verdict", "b1", "draw"], "verdict wants --why"),
            (
                &["verdict", "b1", "draw", "--why", " "],
                "--why wants a text",
            ),
            (
                &["verdict", "b1", "draw", "--why", "--by", "owner"],
                "--why wants a text",
            ),
            (
                &["verdict", "b1", "draw", "--why", "x", "--by", "me"],
                "--by wants owner, not me",
            ),
            (
                &["verdict", "b1", "b2", "draw", "--why", "x"],
                "verdict wants one of draw, fix, unsure, worse, not b2",
            ),
            (
                &["verdict", "b1", "draw", "b2", "--why", "x"],
                "verdict does not take b2",
            ),
        ] {
            let found = whole(words).unwrap_err();
            assert!(found.contains(why), "{words:?}: {found}");
        }
    }

    #[test]
    fn help_is_no_error_and_ask_has_its_own() {
        let help = |words: &str| parsed(words).unwrap_err();
        assert!(help("--help").starts_with("help: usage: scripts/assay <command>"));
        assert!(help("try --help").starts_with("help: usage: scripts/assay <command>"));
        for words in ["ask --help", "help ask", "ask b1 near --help"] {
            assert!(
                help(words).starts_with("help: usage: scripts/assay ask"),
                "{words}"
            );
        }
        assert!(help("ask").starts_with("usage: scripts/assay ask"));
        assert!(help("").starts_with("usage: scripts/assay <command>"));
        assert!(USAGE.contains("a strip up to 2 m wide beside a wall of the"));
        for line in USAGE.lines().chain(ASK_USAGE.lines()) {
            assert!(line.len() <= 100, "{line}");
        }
    }

    #[test]
    fn a_list_has_a_question_a_line() {
        assert_eq!(
            command("ask b1 -"),
            Command::AskEach {
                building: "b1".into()
            }
        );
        let why = parsed("ask b1 - --all").unwrap_err();
        assert!(why.contains("ask does not take --all"), "{why}");
        let list =
            "height 1 2\n\n # a note\nsection 5 --all\r\n-\nheight 1 2 --help\n--all\nroof 5\n";
        let found = questions(list).unwrap();
        let lines: Vec<&str> = found.iter().map(|one| one.line.as_str()).collect();
        let all = [
            "height 1 2",
            "section 5 --all",
            "-",
            "height 1 2 --help",
            "--all",
            "roof 5",
        ];
        assert_eq!(lines, all);
        let section = Question::Section { z: 5.0, half: 0.5 };
        assert_eq!(found[1].asked, Ok((section, true)));
        for bad in &found[2..] {
            let why = bad.asked.as_ref().unwrap_err();
            assert_eq!(why.lines().count(), 1, "{why}");
        }
    }

    #[test]
    fn a_list_without_a_question_or_with_too_many_is_refused_whole() {
        let list = |count: usize| "height 1 2\n# a note\n".repeat(count);
        assert_eq!(questions(&list(200)).unwrap().len(), 200);
        let why = questions(&list(201)).unwrap_err();
        assert!(
            why.contains("201 questions, and a call takes 200 at most"),
            "{why}"
        );
        for none in ["", "\n# a note\n"] {
            let why = questions(none).unwrap_err();
            assert!(why.contains("no question"), "{why}");
        }
    }

    /// An agent took the corners' order for x0 y0 x1 y1 z0 z1, and was answered about another box.
    #[test]
    fn the_example_of_a_box_can_be_read_in_one_order_alone() {
        let readme = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../pipeline/towers/README.md"
        );
        let readme = std::fs::read_to_string(readme).unwrap();
        let (_, example) = readme.split_once("scripts/assay ask <id> box ").unwrap();
        let example = example.split('`').next().unwrap();
        let Command::Ask {
            question: Question::Box { low, high },
            ..
        } = command(&format!("ask b1 box {example}"))
        else {
            panic!("{example}");
        };
        assert!((0..3).all(|k| low[k] < high[k]), "{example}");
        let [x0, y0, x1, y1, z0, z1] = [low, high].as_flattened().try_into().unwrap();
        assert!(x0 > x1 || y0 > y1 || z0 > z1, "{example}");
        for text in [readme.as_str(), ASK_USAGE] {
            assert!(text.contains("x0 y0 z0 x1 y1 z1"));
        }
    }

    #[test]
    fn a_fold_is_of_one_building_and_has_no_flag() {
        let fold = Command::Fold {
            building: "b1".into(),
        };
        assert_eq!(command("fold b1"), fold);
        assert!(parsed("fold").unwrap_err().starts_with("usage: "));
        for (words, why) in [
            ("fold b1 --all", "fold does not take --all"),
            ("fold b1 b2", "fold does not take b2"),
        ] {
            assert_eq!(parsed(words).unwrap_err(), why);
        }
    }

    #[test]
    fn why_scores_are_old_is_asked_of_any_number_in_one_request() {
        let score = |words: &str| match command(words) {
            Command::Score(score) => score,
            other => panic!("{other:?}"),
        };
        for words in ["score --why", "score b1 --why", "score b1 b2 --why"] {
            let score = score(words);
            assert_eq!(
                (score.part, score.is_of_several()),
                (Part::Why, false),
                "{words}"
            );
        }
        for words in [
            "score --all",
            "score --stale",
            "score b1 --stale",
            "score b1 b2",
        ] {
            assert!(score(words).is_of_several(), "{words}");
        }
        assert!(!score("score b1").is_of_several());
        assert!(parsed("score").is_err());
    }

    #[test]
    fn only_new_and_fold_may_not_be_asked_twice() {
        for words in ["new b1", "fold b1"] {
            assert!(!command(words).may_repeat(), "{words}");
        }
        for words in [
            "try b1",
            "look b1 3d",
            "list",
            "score b1",
            "verdict b1 draw --why x",
            "photo b1",
        ] {
            assert!(command(words).may_repeat(), "{words}");
        }
    }
}
