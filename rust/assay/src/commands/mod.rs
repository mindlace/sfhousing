//! The commands of an agent that models a building, one module each. The server runs them; the
//! client reads the same words (`words`) and sends a score or a review of several buildings one by one.

mod ask;
mod fold;
mod list;
mod look;
mod new;
mod photo;
mod profile;
mod review;
mod score;
pub mod times;
mod trees;
mod try_shape;
mod verdict;
mod walls;
pub mod words;

use std::collections::HashMap;
use std::fmt::Display;
use std::fs;
use std::hash::Hash;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError, TryLockError};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde::de::DeserializeOwned;
use sfh_evidence::photo::Fetches;
use sfh_evidence::{
    CloudKey, Ept, EvidenceCache, Fetch, PointsKey, SURVEY_URL, survey_count, survey_points,
};
use sfh_measure::{
    BadQuestion, Cloud, Draft, Frame, Ground, Picture, Points, Site, SiteInMap, Triangle, cut_to,
    draft, plan_outline, read_mesh,
};

use crate::shape_file::{self, Head, Text, Texts};
use crate::{
    Ask, City, Error, Line, Reply, Request, Room, Seat, Turn, Which, WorkerError, Workers,
    weight_of, write_png,
};
use times::{Stage, Times};
use words::{Asked, Command, Part, Review, Score};

pub const NO_EVIDENCE: &str = "no survey evidence (LiDAR)";
/// How far past the footprint a shape is measured and drawn. A cloud's grid spans its model, which
/// may have a corner anywhere; the boundary is 2 m, and an entrance or a canopy 8 m at most.
const REACH_M: f64 = 30.0;

/// What the server has for its jobs, and keeps from one to the next.
pub struct Tools {
    pub city: City,
    pub line: Line,
    /// For the calls whose evidence is in memory, which do not take the line.
    pub room: Room,
    pub workers: Workers,
    pub evidence: EvidenceCache,
    /// The folder of the survey's files, and where one that it lacks comes from.
    pub survey: PathBuf,
    pub survey_fetch: Arc<dyn Fetch>,
    /// The folder that keeps the City's photos, and where a tile that it lacks comes from.
    pub imagery: PathBuf,
    pub photo_fetch: Arc<dyn Fetch>,
    pub photo_fetches: Fetches,
    /// A wait longer than this for the City's photos is told.
    pub say_after: Duration,
    /// The shape files that the jobs have read.
    pub texts: Texts,
    /// Opened when it is first asked for.
    pub ept: Kept<(), Ept>,
    /// Where each building stands, by its id and those it replaces.
    pub sites: Kept<Drawn, SiteInMap>,
    /// What is drawn of them now, in the frame at their site that is turned 0 degrees.
    pub today: Kept<Drawn, Vec<Triangle>>,
    /// The first draft of a building; one without a shape file is asked about in its frame. None of
    /// a building that the survey has no point of.
    pub drafts: Kept<String, Option<Draft>>,
}

/// A building's id and those of the buildings that its file replaces.
type Drawn = (String, Vec<String>);

/// Things kept from one job to the next: whoever comes first makes one, and the others wait for it.
/// A failure is not kept. Over the limit, the one asked for longest ago goes; a job that holds it
/// still has it.
pub struct Kept<K, V>(Mutex<Slots<K, V>>);
type Slot<V> = Mutex<Option<Arc<V>>>;

struct Slots<K, V> {
    most: usize,
    /// How often anything was asked for.
    asked: u64,
    /// Each with the time it was last asked for, by `asked`.
    slots: HashMap<K, (u64, Arc<Slot<V>>)>,
}

/// Without a limit.
impl<K, V> Default for Kept<K, V> {
    fn default() -> Kept<K, V> {
        Kept::at_most(usize::MAX)
    }
}

impl<K, V> Kept<K, V> {
    pub fn at_most(most: usize) -> Kept<K, V> {
        Kept(Mutex::new(Slots {
            most,
            asked: 0,
            slots: HashMap::new(),
        }))
    }
}

impl<K: Clone + Eq + Hash, V> Kept<K, V> {
    fn get<E>(&self, key: K, make: impl FnOnce() -> Result<V, E>) -> Result<Arc<V>, E> {
        let slot = self.slot(key);
        let mut slot = slot.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(kept) = &*slot {
            return Ok(Arc::clone(kept));
        }
        let made = Arc::new(make()?);
        *slot = Some(Arc::clone(&made));
        Ok(made)
    }

    /// What is kept under the key, now the last one asked for. None when there is nothing, or it is
    /// still being made.
    fn kept(&self, key: &K) -> Option<Arc<V>> {
        let mut all = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let Slots { asked, slots, .. } = &mut *all;
        let (at, slot) = slots.get_mut(key)?;
        let kept = match slot.try_lock() {
            Ok(slot) => slot.clone(),
            // as in `get`: whoever panicked while making one left nothing, and another may have come
            Err(TryLockError::Poisoned(slot)) => slot.into_inner().clone(),
            // it is being made
            Err(TryLockError::WouldBlock) => None,
        }?;
        *asked += 1;
        *at = *asked;
        Some(kept)
    }

    fn slot(&self, key: K) -> Arc<Slot<V>> {
        // whole whatever panicked: nothing in here does
        let mut all = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let Slots { most, asked, slots } = &mut *all;
        *asked += 1;
        if !slots.contains_key(&key) && slots.len() >= *most {
            let oldest = slots.iter().min_by_key(|(_, (at, _))| *at);
            if let Some(oldest) = oldest.map(|(key, _)| key.clone()) {
                slots.remove(&oldest);
            }
        }
        let (at, slot) = slots.entry(key).or_default();
        *at = *asked;
        Arc::clone(slot)
    }
}

/// What a command prints, and its exit code.
#[derive(Debug, Default, PartialEq)]
pub struct Answer {
    pub code: i32,
    pub out: String,
    pub err: String,
}

impl Answer {
    fn of(out: String) -> Answer {
        Answer {
            out,
            ..Answer::default()
        }
    }
}

/// Why a command ends without its work done.
#[derive(Debug)]
pub enum Stop {
    /// Whoever asked has left.
    Gone,
    /// It was asked wrongly or cannot run (code 2), or the building's file has a fault (code 1).
    Refused { why: String, code: i32 },
    /// A failure of the server's own.
    Failed(String),
}

impl Stop {
    fn asked_wrongly(why: impl Display) -> Stop {
        Stop::Refused {
            why: why.to_string(),
            code: 2,
        }
    }

    /// What it needs is not to be had.
    fn cannot_run(why: impl Display) -> Stop {
        Stop::asked_wrongly(why)
    }

    /// The building or its file does not allow it.
    fn cannot(why: impl Display) -> Stop {
        Stop::Refused {
            why: why.to_string(),
            code: 1,
        }
    }
}

impl From<WorkerError> for Stop {
    fn from(why: WorkerError) -> Stop {
        match why {
            WorkerError::Refused { message, code } => Stop::Refused { why: message, code },
            why => Stop::Failed(why.to_string()),
        }
    }
}

impl From<BadQuestion> for Stop {
    fn from(why: BadQuestion) -> Stop {
        Stop::asked_wrongly(why)
    }
}

impl From<sfh_evidence::Error> for Stop {
    fn from(why: sfh_evidence::Error) -> Stop {
        Stop::Failed(why.to_string())
    }
}

impl From<Error> for Stop {
    fn from(why: Error) -> Stop {
        Stop::Failed(why.to_string())
    }
}

/// One command, asked by one client.
pub struct Job<'a> {
    pub tools: &'a Tools,
    pub request: &'a Request,
    pub asked: &'a Asked,
    /// Whether the client has left, and what tells it of a wait.
    pub gone: &'a (dyn Fn() -> bool + Sync),
    pub say: &'a (dyn Fn(Reply) + Sync),
    /// What it spends on each stage.
    pub times: Times,
}

/// What `find` answers.
#[derive(Debug, Deserialize)]
struct Found {
    bid: String,
    lots: Vec<String>,
    /// Its shape file's name.
    name: Option<String>,
}

/// A building's shape file as it was when the command began.
struct File<'a> {
    name: String,
    text: Text<'a>,
    /// None when a worker cannot read it either.
    head: Option<Head>,
}

/// A building, where it stands and the frame it is worked on in.
struct Placed<'a> {
    bid: String,
    file: Option<File<'a>>,
    in_map: Arc<SiteInMap>,
    frame: Frame,
    /// In the frame.
    site: Site,
}

/// Leave to work on a building's points: slots of the machine's, or a place in the server's room when
/// they are in memory. Dropping it gives them up.
enum Leave<'a> {
    Turn { _turn: Turn<'a> },
    Seat { _seat: Seat<'a> },
}

/// A shape without its part that is too far off to be drawn.
struct Cut {
    triangles: Vec<Triangle>,
    /// How far past the footprint the shape goes, when some was left out.
    goes_on_m: Option<f64>,
}

/// The command's answer.
pub fn run(job: &Job) -> Result<Answer, Stop> {
    let made = job.tools.city.wait(job.gone, &mut |reply| (job.say)(reply));
    made.ok_or(Stop::Gone)??;
    match &job.asked.command {
        Command::Try { building, all } => try_shape::run(job, building, *all),
        Command::Look {
            building,
            view,
            with_today,
        } => look::run(job, building, view, *with_today),
        Command::Ask {
            building,
            question,
            all,
        } => ask::run(job, building, question, *all),
        Command::AskEach { building } => ask::run_each(job, building),
        Command::Profile { building, step } => profile::run(job, building, *step),
        Command::Walls { building, walls } => walls::run(job, building, walls),
        Command::Photo {
            building,
            years,
            margin,
        } => photo::run(job, building, years, *margin),
        Command::Fold { building } => fold::run(job, building),
        Command::Review(Review { buildings, name }) => match &buildings[..] {
            [building] => review::run(job, building, name.as_deref()),
            _ => Err(Stop::asked_wrongly(
                "a server reviews one building a request",
            )),
        },
        Command::New { building } => new::run(job, building),
        Command::List { building, json } => list::run(job, building.as_deref(), *json),
        Command::Score(Score {
            buildings,
            part: Part::Why,
            ..
        }) => score::why(job, buildings),
        Command::Score(Score {
            buildings,
            dry_run,
            part,
            ..
        }) => match &buildings[..] {
            [building] => score::run(job, building, *dry_run, *part),
            _ => Err(Stop::asked_wrongly(
                "a server scores one building a request",
            )),
        },
        Command::Verdict(given) => verdict::run(job, given),
    }
}

impl Job<'_> {
    fn towers_dir(&self) -> PathBuf {
        shape_file::folder(&self.request.worktree)
    }

    /// A worker's answer, and the data beside it.
    fn ask<T: DeserializeOwned>(&self, ask: &Ask) -> Result<(T, Vec<u8>), WorkerError> {
        let started = Instant::now();
        let mut waited = Duration::ZERO;
        let given = self.tools.workers.ask_after(ask, &mut waited);
        self.times.add(Stage::WorkerWait, waited);
        let worked = started.elapsed().saturating_sub(waited);
        self.times.add(Stage::Worker, worked);
        given
    }

    fn find(&self, building: &str) -> Result<Found, Stop> {
        let ask = Ask::Find {
            towers_dir: self.towers_dir(),
            building: building.to_owned(),
        };
        Ok(self.ask(&ask)?.0)
    }

    /// The building's shape file, when there is one.
    fn file(&self, found: &Found) -> Result<Option<File<'_>>, Stop> {
        let Some(name) = &found.name else {
            return Ok(None);
        };
        let texts = &self.tools.texts;
        let text = texts.read(&self.request.worktree, name, self.gone);
        let text = text.map_err(Stop::asked_wrongly)?.ok_or(Stop::Gone)?;
        Ok(Some(File {
            name: name.clone(),
            head: shape_file::head(&text.text),
            text,
        }))
    }

    /// Waits for `weight` slots. A job that has them waits for no more.
    fn turn(&self, weight: usize) -> Result<Turn<'_>, Stop> {
        let mut say = |reply| (self.say)(reply);
        let turn = self.times.of(Stage::Line, || {
            self.tools.line.wait(weight, self.gone, &mut say)
        });
        turn.ok_or(Stop::Gone)
    }

    /// Gives up the slots of a part that is done, and waits for those of the next in the same place.
    fn turn_again(&self, turn: Turn, weight: usize) -> Result<Turn<'_>, Stop> {
        let mut say = |reply| (self.say)(reply);
        let turn = self.times.of(Stage::Line, || {
            self.tools.line.again(turn, weight, self.gone, &mut say)
        });
        turn.ok_or(Stop::Gone)
    }

    fn site(&self, bid: &str, replaces: &[String]) -> Result<Arc<SiteInMap>, Stop> {
        let key = (bid.to_owned(), replaces.to_vec());
        self.tools.sites.get(key, || {
            let ask = Ask::Site {
                bid: bid.to_owned(),
                replaces: replaces.to_vec(),
            };
            Ok(self.ask(&ask)?.0)
        })
    }

    fn ept(&self) -> sfh_evidence::Result<Arc<Ept>> {
        let Tools {
            survey,
            survey_fetch,
            ..
        } = self.tools;
        let open = || Ept::open(SURVEY_URL, survey, survey_fetch.clone());
        self.tools.ept.get((), open)
    }

    /// How many slots the work on the building's points takes.
    fn weight(&self, site: &SiteInMap) -> Result<usize, Stop> {
        Ok(weight_of(survey_count(&*self.ept()?, site)?))
    }

    fn points(&self, site: &SiteInMap, key: PointsKey, frame: &Frame) -> Result<Arc<Points>, Stop> {
        let read = || survey_points(&*self.ept()?, site, frame);
        let evidence = &self.tools.evidence;
        Ok(self.times.of(Stage::Points, || evidence.get(key, read))?)
    }

    /// The first draft of a building with no shape file; none when the survey has no point of it.
    /// Reads its points, so the job has its slots first.
    fn draft(&self, site: &SiteInMap) -> Result<Option<Draft>, Stop> {
        let made = self.tools.drafts.get(site.bid.clone(), || {
            let frame = level(site);
            let key = PointsKey::new(&site.bid, &[], &frame);
            let points = self.points(site, key, &frame)?;
            let in_frame = site.in_frame(&frame);
            if !Cloud::of(points.clone(), &in_frame, &[]).has_points() {
                return Ok(None);
            }
            Ok::<_, Stop>(Some(draft(points, &in_frame)?))
        })?;
        Ok(made.as_ref().clone())
    }

    /// The building ready to be worked on, with the slots of the job: in its file's frame, or in the
    /// one that `new` would give it.
    fn placed(&self, building: &str) -> Result<(Placed<'_>, Turn<'_>), Stop> {
        let found = self.find(building)?;
        let file = self.file(&found)?;
        self.place(found, file)
    }

    /// The building with its cloud, whatever its file has, for a command that needs no more. When both
    /// are in memory it takes no slots, which are for reading them.
    fn with_cloud(&self, building: &str) -> Result<(Placed<'_>, Arc<Cloud>, Leave<'_>), Stop> {
        let found = self.find(building)?;
        let file = self.file(&found)?;
        let (head, in_map) = self.stand(&found.bid, file.as_ref())?;
        if let Some(frame) = self.kept_frame(head.as_ref(), &in_map) {
            let replaces = head.as_ref().map_or(&[][..], |head| &head.replaces);
            let key = PointsKey::new(&found.bid, replaces, &frame);
            if let Some((cloud, seat)) = self.kept_cloud(&key)? {
                let placed = Placed::of(found.bid, file, in_map, frame);
                let cloud = placed.surveyed(cloud)?;
                return Ok((placed, cloud, Leave::Seat { _seat: seat }));
            }
        }
        let (placed, turn) = self.place(found, file)?;
        let (cloud, _) = self.cloud(&placed, None)?;
        Ok((placed, cloud, Leave::Turn { _turn: turn }))
    }

    /// The cloud of no model, with a place in the room, when it and its points are kept.
    fn kept_cloud(&self, key: &PointsKey) -> Result<Option<(Arc<Cloud>, Seat<'_>)>, Stop> {
        let Tools { evidence, room, .. } = self.tools;
        let key = CloudKey::new(key, &[]);
        let mut say = |reply| (self.say)(reply);
        self.times.of(Stage::Line, || {
            seated_with(evidence, room, &key, self.gone, &mut say)
        })
    }

    fn place<'a>(
        &'a self,
        found: Found,
        file: Option<File<'a>>,
    ) -> Result<(Placed<'a>, Turn<'a>), Stop> {
        let Found { bid, .. } = found;
        let (head, in_map) = self.stand(&bid, file.as_ref())?;
        let turn = self.turn(self.weight(&in_map)?)?;
        let frame = self.frame(head, &in_map)?;
        Ok((Placed::of(bid, file, in_map, frame), turn))
    }

    /// The building ready to be drawn over a photo, without slots: one with no shape file has them
    /// while its first draft is made.
    fn placed_in_no_turn(&self, building: &str) -> Result<Placed<'_>, Stop> {
        let found = self.find(building)?;
        let file = self.file(&found)?;
        if file.is_none() {
            return Ok(self.place(found, file)?.0);
        }
        let (head, in_map) = self.stand(&found.bid, file.as_ref())?;
        let frame = self.frame(head, &in_map)?;
        Ok(Placed::of(found.bid, file, in_map, frame))
    }

    /// What the file says of the building's place, and where the city has it.
    fn stand(
        &self,
        bid: &str,
        file: Option<&File>,
    ) -> Result<(Option<Head>, Arc<SiteInMap>), Stop> {
        let head = file.map(|file| {
            let unread = || {
                let name = &file.name;
                Stop::cannot(format!(
                    "{name} cannot be read: scripts/assay try {bid} says why"
                ))
            };
            file.head.clone().ok_or_else(unread)
        });
        let head = head.transpose()?;
        let replaces = head.as_ref().map_or(&[][..], |head| &head.replaces);
        let in_map = self.site(bid, replaces)?;
        if let Some(why) = head
            .as_ref()
            .and_then(|head| frame_problem(&in_map, &head.frame))
        {
            return Err(Stop::cannot(format!("{bid}: {why}")));
        }
        Ok((head, in_map))
    }

    /// The file's frame, or the one that `new` would give the building.
    fn frame(&self, head: Option<Head>, in_map: &SiteInMap) -> Result<Frame, Stop> {
        Ok(match head {
            Some(head) => head.frame,
            None => frame_of(self.draft(in_map)?.as_ref(), in_map),
        })
    }

    /// As `frame`, when no points have to be read to tell it.
    fn kept_frame(&self, head: Option<&Head>, in_map: &SiteInMap) -> Option<Frame> {
        match head {
            Some(head) => Some(head.frame),
            None => {
                let draft = self.tools.drafts.kept(&in_map.bid)?;
                Some(frame_of(Option::as_ref(&draft), in_map))
            }
        }
    }

    /// The points about the building and what is the building's of them, on the ground of its
    /// footprint and of the model's outline. Refused when the survey has no point of it.
    fn cloud(
        &self,
        placed: &Placed,
        model: Option<&[Triangle]>,
    ) -> Result<(Arc<Cloud>, Arc<Points>), Stop> {
        let (cloud, all) = self.cloud_of_any(placed, model)?;
        Ok((placed.surveyed(cloud)?, all))
    }

    /// The same whatever the survey has there: the ground alone, or nothing.
    fn cloud_of_any(
        &self,
        placed: &Placed,
        model: Option<&[Triangle]>,
    ) -> Result<(Arc<Cloud>, Arc<Points>), Stop> {
        let outlines: Vec<Ground> = self.times.of(Stage::Measuring, || {
            model.map(plan_outline).into_iter().collect()
        });
        let key = placed.points_key();
        let points = || self.points(&placed.in_map, key.clone(), &placed.frame);
        // Before the cloud is asked for: one without points is not kept. And again after it, so that
        // the points are never let go while a cloud that holds them stays.
        let all = points()?;
        let of = || Ok(Cloud::of(all.clone(), &placed.site, &outlines));
        let evidence = &self.tools.evidence;
        let cloud = self.times.of(Stage::Measuring, || {
            evidence.get(CloudKey::new(&key, &outlines), of)
        })?;
        points()?;
        Ok((cloud, all))
    }

    /// The shape as the file has it, joined and not cut yet, within reach.
    fn model(&self, placed: &Placed) -> Result<Option<Cut>, Stop> {
        let Some(file) = &placed.file else {
            return Ok(None);
        };
        let ask = Ask::Meshes {
            name: Some(file.name.clone()),
            text: Some(file.text.text.clone()),
            bid: placed.bid.clone(),
            frame: placed.frame.into(),
            want: vec![Which::Model],
        };
        let (Corners {}, bytes) = self.ask(&ask)?;
        let model = within_reach(&placed.site, &bytes);
        model.map(Some).map_err(Stop::cannot)
    }

    /// What is drawn there now, in the frame of the work.
    fn today(&self, placed: &Placed) -> Result<Vec<Triangle>, Stop> {
        let fixed = level(&placed.in_map);
        let key = (placed.bid.clone(), placed.replaces().to_vec());
        let today = self.tools.today.get(key, || {
            let file = placed.file.as_ref();
            let ask = Ask::Meshes {
                name: file.map(|file| file.name.clone()),
                text: file.map(|file| file.text.text.clone()),
                bid: placed.bid.clone(),
                frame: fixed.into(),
                want: vec![Which::Today],
            };
            let (Corners {}, bytes) = self.ask(&ask)?;
            read_mesh(&bytes).map_err(|why| Stop::Failed(why.to_string()))
        })?;
        let turned = |[x, y, z]: [f64; 3]| {
            let [x, y] = placed.frame.to_local(fixed.to_map([x, y]));
            [x, y, z]
        };
        Ok(today.iter().map(|corners| corners.map(turned)).collect())
    }

    /// The folder of the building's pictures.
    fn work(&self, bid: &str) -> PathBuf {
        match &self.asked.work {
            Some(folder) => self.request.cwd.join(folder),
            None => {
                let own = self.request.worktree.join("pipeline/.cache/towers");
                own.join(bid)
            }
        }
    }

    /// Writes the picture, and gives the line that says where it is.
    fn save(&self, bid: &str, name: &str, picture: &Picture) -> Result<String, Stop> {
        let folder = self.work(bid);
        fs::create_dir_all(&folder).map_err(Error::at(&folder))?;
        let path = folder.join(format!("{name}.png"));
        self.times
            .of(Stage::Drawing, || write_png(&path, picture))?;
        Ok(format!("{name}: {}\n", path.display()))
    }
}

/// The cloud and a place in the room, when the cloud and its points are kept. Nothing is read, and
/// nobody who reads is waited for.
fn seated_with<'a>(
    evidence: &EvidenceCache,
    room: &'a Room,
    key: &CloudKey,
    gone: &dyn Fn() -> bool,
    said: &mut dyn FnMut(Reply),
) -> Result<Option<(Arc<Cloud>, Seat<'a>)>, Stop> {
    if evidence.kept_cloud(key).is_none() {
        return Ok(None);
    }
    let seat = room.enter(gone, said).ok_or(Stop::Gone)?;
    // They may have gone meanwhile. Only who has a place holds what is no longer kept, so that those
    // who wait take no memory past the limit.
    Ok(evidence.kept_cloud(key).map(|cloud| (cloud, seat)))
}

/// What `meshes` answers is known by the bytes: one mesh is asked for at a time.
#[derive(Deserialize)]
struct Corners {}

impl<'a> Placed<'a> {
    fn of(bid: String, file: Option<File<'a>>, in_map: Arc<SiteInMap>, frame: Frame) -> Placed<'a> {
        Placed {
            site: in_map.in_frame(&frame),
            bid,
            file,
            in_map,
            frame,
        }
    }

    fn replaces(&self) -> &[String] {
        let head = self.file.as_ref().and_then(|file| file.head.as_ref());
        head.map_or(&[], |head| &head.replaces)
    }

    /// The cloud, refused when the survey has no point of the building.
    fn surveyed(&self, cloud: Arc<Cloud>) -> Result<Arc<Cloud>, Stop> {
        if cloud.has_points() {
            return Ok(cloud);
        }
        Err(Stop::cannot_run(format!("{}: {NO_EVIDENCE}", self.bid)))
    }

    fn points_key(&self) -> PointsKey {
        PointsKey::new(&self.bid, self.replaces(), &self.frame)
    }
}

/// Metres from the building's middle that a frame may start: a landmark of many lots is 500 m long.
const FRAME_WITHIN_M: f64 = 2_000.0;

/// Why the frame is no frame of the building: read in it, the points would be out of all reach, and
/// far enough out, no number the ground is kept in would hold them.
fn frame_problem(site: &SiteInMap, frame: &Frame) -> Option<String> {
    let [x, y] = site.origin;
    let away = (frame.origin[0] - x).hypot(frame.origin[1] - y);
    if away > FRAME_WITHIN_M {
        return Some(format!(
            "the frame starts over {FRAME_WITHIN_M:.0} m from the building: put its origin at the \
             building's middle, [{x}, {y}]"
        ));
    }
    let is_turned_over = frame.angle_deg.abs() > 360.0;
    is_turned_over.then(|| "the frame is turned by over 360 degrees: turn it by less".to_owned())
}

/// The frame of a building without a shape file: its first draft's, or one that is not turned.
fn frame_of(draft: Option<&Draft>, in_map: &SiteInMap) -> Frame {
    draft.map_or_else(
        || level(in_map),
        |draft| Frame {
            origin: in_map.origin,
            angle_deg: draft.angle,
        },
    )
}

/// The frame at a building's site that is not turned.
fn level(site: &SiteInMap) -> Frame {
    Frame {
        origin: site.origin,
        angle_deg: 0.0,
    }
}

/// The mesh, without what is over `REACH_M` past the footprint.
fn within_reach(site: &Site, bytes: &[u8]) -> Result<Cut, String> {
    let triangles = read_mesh(bytes).map_err(|why| why.to_string())?;
    let Some([x0, y0, x1, y1]) = site.footprint.bounds() else {
        return Ok(Cut {
            triangles,
            goes_on_m: None,
        });
    };
    let past = |[x, y, _]: &[f64; 3]| (x0 - x).max(x - x1).max(y0 - y).max(y - y1);
    let far = triangles
        .as_flattened()
        .iter()
        .map(past)
        .fold(0.0, f64::max);
    if far <= REACH_M {
        return Ok(Cut {
            triangles,
            goes_on_m: None,
        });
    }
    let reach = [x0 - REACH_M, y0 - REACH_M, x1 + REACH_M, y1 + REACH_M];
    Ok(Cut {
        triangles: cut_to(&triangles, reach),
        goes_on_m: Some(far),
    })
}

impl Cut {
    /// A line that says what was left out, when some was.
    fn told(&self) -> Option<String> {
        let far = self.goes_on_m?;
        Some(format!(
            "the shape goes on to {far:.0} m past the footprint: the part over {REACH_M:.0} m past \
             it is left out of the numbers and the picture\n"
        ))
    }
}

#[cfg(test)]
mod tests {
    use std::panic::{AssertUnwindSafe, catch_unwind};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::thread;

    use super::*;
    use crate::testing::ends;

    #[test]
    fn a_thing_is_made_once_and_a_failure_is_made_again() {
        let kept: Kept<&str, usize> = Kept::default();
        assert_eq!(kept.get("a", || Err("no")), Err("no"));
        let made = AtomicUsize::new(0);
        thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    kept.get("a", || Ok::<_, ()>(made.fetch_add(1, Ordering::Relaxed)))
                        .unwrap()
                });
            }
        });
        assert_eq!(made.into_inner(), 1);
        assert_eq!(kept.get("b", || Ok::<_, ()>(7)), Ok(Arc::new(7)));
    }

    #[test]
    fn a_look_at_what_is_kept_makes_nothing_and_waits_for_nobody() {
        let kept: Kept<&str, usize> = Kept::at_most(1);
        assert_eq!(kept.kept(&"a"), None);
        let make = || {
            assert_eq!(kept.kept(&"a"), None, "it is being made");
            Ok::<_, ()>(1)
        };
        kept.get("a", make).unwrap();
        assert_eq!(kept.kept(&"b"), None);
        assert_eq!(kept.kept(&"a"), Some(Arc::new(1)));
    }

    #[test]
    fn what_is_made_after_a_panic_is_seen() {
        let kept: Kept<&str, usize> = Kept::default();
        let panics = || kept.get("a", || -> Result<usize, ()> { panic!("in a test") });
        assert!(catch_unwind(AssertUnwindSafe(panics)).is_err());
        assert_eq!(kept.kept(&"a"), None);
        kept.get("a", || Ok::<_, ()>(1)).unwrap();
        assert_eq!(kept.kept(&"a"), Some(Arc::new(1)));
    }

    #[test]
    fn evidence_that_goes_while_a_call_waits_leaves_it_without_a_place() {
        ends(|| {
            let points = |count: usize| Points {
                xyz: vec![[0.0; 3]; count],
                noise: vec![false; count],
            };
            let key = |bid: &str| {
                let frame = Frame {
                    origin: [0.0; 2],
                    angle_deg: 0.0,
                };
                PointsKey::new(bid, &[], &frame)
            };
            let nowhere = Site {
                bid: "a".into(),
                footprint: Ground::from_rings(&[]),
                neighbours: vec![],
                lots: Ground::from_rings(&[]),
            };
            let evidence = EvidenceCache::new(100_000);
            let all = evidence.get(key("a"), || Ok(points(10))).unwrap();
            let cloud_key = CloudKey::new(&key("a"), &[]);
            let cloud = || Ok(Cloud::of(all, &nowhere, &[]));
            evidence.get(cloud_key.clone(), cloud).unwrap();
            let room = Room::new(1, Duration::ZERO);
            let look = |said: &mut dyn FnMut(Reply)| {
                let found = seated_with(&evidence, &room, &cloud_key, &|| false, said);
                found.unwrap().is_some()
            };
            assert!(look(&mut |_| panic!("no wait")));
            // told of its wait, another building takes all there is, and the place is free
            let mut seat = room.enter(&|| false, &mut |_| ());
            let mut waits = 0;
            let found = look(&mut |_| {
                waits += 1;
                evidence.get(key("b"), || Ok(points(4000))).unwrap();
                seat = None;
            });
            assert_eq!((found, waits, room.counts().inside), (false, 1, 0));
        });
    }

    #[test]
    fn what_was_asked_for_longest_ago_goes_first() {
        let kept: Kept<&str, usize> = Kept::at_most(2);
        let made = AtomicUsize::new(0);
        let ask = |key| {
            let make = || Ok::<_, ()>(made.fetch_add(1, Ordering::Relaxed));
            *kept.get(key, make).unwrap()
        };
        assert_eq!(["a", "b", "a", "c"].map(ask), [0, 1, 0, 2]);
        assert_eq!(kept.0.lock().unwrap().slots.len(), 2);
        // b made room for c, and makes room for itself with a's
        assert_eq!(["c", "b", "c", "a"].map(ask), [2, 3, 2, 4]);
    }
}
