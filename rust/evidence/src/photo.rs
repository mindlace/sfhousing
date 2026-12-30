//! The City's aerial photos of a building from above, turned into its frame. Only tile.sf.gov is
//! asked for them.
//!
//! The machine keeps each tile once, for all buildings and worktrees, in the pipeline's cache of
//! imagery: `sf-rgb-<year>/19/<x>/<y>.png`, an empty file where the City has no photo. The infrared
//! photo of 2023 has the same form beside it (`sf-irg-2023`, pipeline/lidar-raster), and is never
//! drawn here: its colours are not what the eye sees.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

use png::{ColorType, Decoder, Transformations};
use sfh_measure::{Frame, Picture, SiteInMap, over_photo};

use crate::ept::write_whole;
use crate::{Error, Fetch, FetchError, Result, from_7131};

const ZOOM: u32 = 19;
/// Half the width of EPSG:3857's square, in its metres.
const HALF_WORLD_M: f64 = 20037508.342789244;
/// A tile's side in the same.
const TILE_M: f64 = 2.0 * HALF_WORLD_M / (1u32 << ZOOM) as f64;

/// How many tiles one server fetches at once, for all the photos it is asked for.
pub const FETCHES: usize = 4;
/// How often a fetch that waits looks whether it is still wanted.
const LOOK_EVERY: Duration = Duration::from_millis(250);

/// Leave to fetch, for `FETCHES` tiles at once and each of them once.
#[derive(Default)]
pub struct Fetches {
    running: Mutex<HashSet<(u32, TileAt)>>,
    ended: Condvar,
    calls: AtomicUsize,
}

struct Leave<'a>(&'a Fetches, (u32, TileAt));

impl Fetches {
    /// How many photos wait for their tiles now.
    pub fn calls(&self) -> usize {
        self.calls.load(Ordering::Relaxed)
    }

    /// Waits for room, and for whoever fetches the same tile: it may be in the store by then. None
    /// once the fetch is not wanted any more.
    fn wait(&self, year: u32, at: TileAt, is_over: &dyn Fn() -> bool) -> Option<Leave<'_>> {
        let tile = (year, at);
        let mut running = self.running();
        while running.len() >= FETCHES || running.contains(&tile) {
            if is_over() {
                return None;
            }
            let waited = self.ended.wait_timeout(running, LOOK_EVERY);
            running = waited.unwrap_or_else(PoisonError::into_inner).0;
        }
        running.insert(tile);
        Some(Leave(self, tile))
    }

    fn running(&self) -> MutexGuard<'_, HashSet<(u32, TileAt)>> {
        self.running.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for Leave<'_> {
    fn drop(&mut self) {
        self.0.running().remove(&self.1);
        self.0.ended.notify_all();
    }
}

/// A photo that waits for its tiles, for as long as it does.
struct Call<'a>(&'a Fetches);

impl Call<'_> {
    fn begin(fetches: &Fetches) -> Call<'_> {
        fetches.calls.fetch_add(1, Ordering::Relaxed);
        Call(fetches)
    }
}

impl Drop for Call<'_> {
    fn drop(&mut self) {
        self.0.calls.fetch_sub(1, Ordering::Relaxed);
    }
}

/// Whoever waits for a photo.
pub struct Caller<'a> {
    /// Whether it has left.
    pub gone: &'a (dyn Fn() -> bool + Sync),
    /// After how long it is told, once, how many tiles are left, and what tells it.
    pub notice: Option<(Duration, &'a dyn Fn(usize))>,
}

/// The tiles of one photo, all in the store.
#[derive(Debug, PartialEq)]
pub struct Fetched {
    year: u32,
    margin: f64,
    /// How many the photo's ground takes.
    pub tiles: usize,
    /// How many of those the City has no photo of: white in the picture.
    pub missing: usize,
}

/// How many tiles of the year's photo the store lacks: what `fetch_tiles` would ask for.
pub fn lacking(site: &SiteInMap, frame: &Frame, year: u32, store: &Path, margin: f64) -> usize {
    Tally::of(site, frame, year, store, margin).lacking.len()
}

/// What the store has of a photo.
struct Tally {
    /// How many tiles its ground takes, and how many of them the store says the City has none of.
    tiles: usize,
    missing: usize,
    /// Those that are to be asked for.
    lacking: Vec<TileAt>,
}

impl Tally {
    fn of(site: &SiteInMap, frame: &Frame, year: u32, store: &Path, margin: f64) -> Tally {
        let mut lacking = tiles_under(&corners(site, frame, margin));
        let tiles = lacking.len();
        let mut missing = 0;
        lacking.retain(|at| match kept_tile(year, *at, store) {
            Some(kept) => {
                missing += usize::from(kept.is_none());
                false
            }
            None => true,
        });
        Tally {
            tiles,
            missing,
            lacking,
        }
    }
}

/// Brings to the store what it lacks of the year's photo: the tiles of the footprint and `margin`
/// metres past it. It draws nothing and keeps nothing in memory. None when the caller has left.
///
/// The photo stands where the survey does, so the building's shift is taken off.
pub fn fetch_tiles(
    site: &SiteInMap,
    frame: &Frame,
    year: u32,
    store: &Path,
    margin: f64,
    (fetch, fetches): (&dyn Fetch, &Fetches),
    Caller { gone, notice }: Caller,
) -> Result<Option<Fetched>> {
    let Tally {
        tiles,
        missing,
        lacking,
    } = Tally::of(site, frame, year, store, margin);
    let _call = (!lacking.is_empty()).then(|| Call::begin(fetches));
    let (next, missing) = (AtomicUsize::new(0), AtomicUsize::new(missing));
    let done = AtomicUsize::new(0);
    let failed: Mutex<Option<Error>> = Mutex::default();
    let has_failed = || {
        let failed = failed.lock().unwrap_or_else(PoisonError::into_inner);
        failed.is_some()
    };
    let is_over = || gone() || has_failed();
    let fetch_some = || {
        while !is_over()
            && let Some(at) = lacking.get(next.fetch_add(1, Ordering::Relaxed))
        {
            let Some(_leave) = fetches.wait(year, *at, &is_over) else {
                return;
            };
            match tile(year, *at, store, fetch) {
                Ok(Some(_)) => {}
                Ok(None) => {
                    missing.fetch_add(1, Ordering::Relaxed);
                }
                Err(why) => {
                    let mut failed = failed.lock().unwrap_or_else(PoisonError::into_inner);
                    failed.get_or_insert(why);
                }
            }
            done.fetch_add(1, Ordering::Relaxed);
        }
    };
    thread::scope(|scope| {
        let (working, ended) = channel::<()>();
        for _ in 0..FETCHES.min(lacking.len()) {
            let working = working.clone();
            scope.spawn(|| {
                let _working = working;
                fetch_some();
            });
        }
        drop(working);
        if let Some((after, tell)) = notice
            && ended.recv_timeout(after) == Err(RecvTimeoutError::Timeout)
        {
            tell(lacking.len() - done.load(Ordering::Relaxed));
        }
    });
    if let Some(why) = failed.into_inner().unwrap_or_else(PoisonError::into_inner) {
        return Err(why);
    }
    if gone() {
        return Ok(None);
    }
    Ok(Some(Fetched {
        year,
        margin,
        tiles,
        missing: missing.into_inner(),
    }))
}

/// The photo with the footprint on it, from the tiles that were fetched to the store.
pub fn draw(site: &SiteInMap, frame: &Frame, fetched: &Fetched, store: &Path) -> Picture {
    let Fetched { year, margin, .. } = *fetched;
    let title = format!("City and County of San Francisco aerial, p{year}_rgb8cm");
    let in_frame = site.in_frame(frame);
    let photo = colours(site, frame, year, store);
    over_photo(&in_frame, frame.angle_deg, margin, &title, photo)
}

/// The year's photo as the colour at a place of the frame, from the tiles that the store has; none
/// where it has none.
pub fn colours(
    site: &SiteInMap,
    frame: &Frame,
    year: u32,
    store: &Path,
) -> impl Fn([f64; 2]) -> Option<[u8; 3]> {
    let kept = Tiles {
        year,
        store,
        read: RefCell::default(),
    };
    move |place| kept.colour(in_photo(site, frame, place))
}

/// Where the photo has a place of the frame, in EPSG:3857.
fn in_photo(site: &SiteInMap, frame: &Frame, place: [f64; 2]) -> [f64; 2] {
    let [east, north] = frame.to_map(place);
    from_7131([east + site.shift[0], north + site.shift[1]])
}

/// The corners of the ground that `over_photo` draws, in EPSG:3857 and in turn.
fn corners(site: &SiteInMap, frame: &Frame, margin: f64) -> [[f64; 2]; 4] {
    let bounds = site.in_frame(frame).footprint.bounds().unwrap_or_default();
    // a pixel's middle is on it; a little more, for what is lost in rounding
    let margin = margin + 0.1;
    let [x0, y0, x1, y1] = [
        bounds[0] - margin,
        bounds[1] - margin,
        bounds[2] + margin,
        bounds[3] + margin,
    ];
    [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(|place| in_photo(site, frame, place))
}

/// The tiles that a rectangle in EPSG:3857 lies on, turned as it may be.
fn tiles_under(corners: &[[f64; 2]; 4]) -> Vec<TileAt> {
    let in_tiles = corners.map(|[x, y]| [(x + HALF_WORLD_M) / TILE_M, (HALF_WORLD_M - y) / TILE_M]);
    let span = |of: [f64; 4]| {
        let low = of.into_iter().fold(f64::INFINITY, f64::min);
        (low, of.into_iter().fold(f64::NEG_INFINITY, f64::max))
    };
    let [across, down] = [0, 1].map(|k| {
        let (low, high) = span(in_tiles.map(|at| at[k]));
        low as u32..=high as u32
    });
    // apart when a side of the rectangle parts them; the tile's own sides do so by the ranges
    let is_under = |[x, y]: TileAt| {
        [0, 1].into_iter().all(|k| {
            let [from, to] = [in_tiles[k], in_tiles[k + 1]];
            let along = |[x, y]: [f64; 2]| x * (to[0] - from[0]) + y * (to[1] - from[1]);
            let (x, y) = (f64::from(x), f64::from(y));
            let tile = [[x, y], [x + 1.0, y], [x + 1.0, y + 1.0], [x, y + 1.0]];
            let (a, b) = (span(tile.map(along)), span(in_tiles.map(along)));
            a.0 <= b.1 && b.0 <= a.1
        })
    };
    let all = down.flat_map(|y| across.clone().map(move |x| [x, y]));
    all.filter(|at| is_under(*at)).collect()
}

/// A tile's place in the City's map: columns from the west, rows from the north.
type TileAt = [u32; 2];

/// The tiles of a year that a picture needs, each read when its first pixel is asked for.
struct Tiles<'a> {
    year: u32,
    store: &'a Path,
    /// None where the City has no photo.
    read: RefCell<HashMap<TileAt, Option<Rc<Picture>>>>,
}

impl Tiles<'_> {
    /// The photo's colour at a place in EPSG:3857.
    fn colour(&self, [x, y]: [f64; 2]) -> Option<[u8; 3]> {
        let (across, down) = ((x + HALF_WORLD_M) / TILE_M, (HALF_WORLD_M - y) / TILE_M);
        let tile = self.tile([across as u32, down as u32])?;
        let column = (across.fract() * tile.width as f64) as usize;
        let row = (down.fract() * tile.height as f64) as usize;
        let start = 3 * (row * tile.width + column);
        Some([0, 1, 2].map(|k| tile.rgb[start + k]))
    }

    fn tile(&self, at: TileAt) -> Option<Rc<Picture>> {
        if let Some(tile) = self.read.borrow().get(&at) {
            return tile.clone();
        }
        let tile = kept_tile(self.year, at, self.store).flatten().map(Rc::new);
        self.read.borrow_mut().insert(at, tile.clone());
        tile
    }
}

fn path_of(year: u32, [x, y]: TileAt, store: &Path) -> PathBuf {
    store.join(format!("sf-rgb-{year}/{ZOOM}/{x}/{y}.png"))
}

/// What the store has of a tile: its pixels, or the word that the City has no photo there. None
/// when it has nothing, or a file that is broken.
fn kept_tile(year: u32, at: TileAt, store: &Path) -> Option<Option<Picture>> {
    let bytes = fs::read(path_of(year, at, store)).ok()?;
    if bytes.is_empty() {
        return Some(None);
    }
    pixels_of(&bytes).map(Some)
}

/// The tile's pixels, kept in the store once they are known to be an image; none where the City has
/// no photo, which is kept too, or not the year, which is not.
fn tile(year: u32, at: TileAt, store: &Path, fetch: &dyn Fetch) -> Result<Option<Picture>> {
    if let Some(kept) = kept_tile(year, at, store) {
        return Ok(kept);
    }
    let path = path_of(year, at, store);
    let [x, y] = at;
    let url = format!("https://tile.sf.gov/api/tiles/p{year}_rgb8cm/{ZOOM}/{x}/{y}");
    let (bytes, pixels) = match fetch.get(&url) {
        Ok(bytes) => match pixels_of(&bytes) {
            Some(pixels) => (bytes, Some(pixels)),
            None => {
                let why = FetchError::Other("not an image: try again later".to_owned());
                return Err(Error::Fetch { url, why });
            }
        },
        Err(FetchError::Status(204)) => (Vec::new(), None),
        // the City has no such year, and may have it later
        Err(FetchError::Status(404)) => return Ok(None),
        Err(why) => return Err(Error::Fetch { url, why }),
    };
    write_whole(&path, &bytes).map_err(|why| Error::file(&path, why))?;
    Ok(pixels)
}

/// None when the bytes are not a whole PNG.
fn pixels_of(bytes: &[u8]) -> Option<Picture> {
    let mut decoder = Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let mut read = vec![0; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut read).ok()?;
    let samples = match info.color_type {
        ColorType::Grayscale => 1,
        ColorType::GrayscaleAlpha => 2,
        ColorType::Rgb => 3,
        ColorType::Rgba => 4,
        // the transformation leaves none
        ColorType::Indexed => return None,
    };
    let colour = |pixel: &[u8]| match samples {
        1 | 2 => [pixel[0]; 3],
        _ => [pixel[0], pixel[1], pixel[2]],
    };
    Some(Picture {
        width: info.width as usize,
        height: info.height as usize,
        rgb: read.chunks_exact(samples).flat_map(colour).collect(),
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Barrier;

    use png::Encoder;
    use tempfile::tempdir;

    use super::*;

    const RED: [u8; 3] = [255, 0, 0];
    const BLUE: [u8; 3] = [0, 0, 255];

    fn png(side: u32, rgb: &[u8]) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut encoder = Encoder::new(&mut bytes, side, side);
        encoder.set_color(ColorType::Rgb);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(rgb).unwrap();
        writer.finish().unwrap();
        bytes
    }

    fn of_colour(colour: [u8; 3]) -> Vec<u8> {
        png(4, &colour.repeat(16))
    }

    /// Gives its answers in turn, the first one last in the list, and counts who asks.
    struct City(Mutex<Vec<std::result::Result<Vec<u8>, FetchError>>>);

    impl City {
        fn of<const N: usize>(answers: [std::result::Result<Vec<u8>, FetchError>; N]) -> City {
            City(Mutex::new(answers.into_iter().rev().collect()))
        }

        fn left(&self) -> usize {
            self.0.lock().unwrap().len()
        }
    }

    impl Fetch for City {
        fn get(&self, url: &str) -> std::result::Result<Vec<u8>, FetchError> {
            assert!(url.starts_with("https://tile.sf.gov/api/tiles/p2023_rgb8cm/19/"));
            self.0.lock().unwrap().pop().expect("no more is asked for")
        }
    }

    fn fetched(city: &City, folder: &Path) -> Result<Option<[u8; 3]>> {
        let tile = tile(2023, [1, 2], folder, city)?;
        Ok(tile.map(|tile| [tile.rgb[0], tile.rgb[1], tile.rgb[2]]))
    }

    /// The tile that `fetched` asks for, where the store has it.
    fn stored(folder: &Path) -> PathBuf {
        folder.join("sf-rgb-2023/19/1/2.png")
    }

    fn store(folder: &Path, bytes: &[u8]) {
        fs::create_dir_all(stored(folder).parent().unwrap()).unwrap();
        fs::write(stored(folder), bytes).unwrap();
    }

    #[test]
    fn a_tile_is_fetched_once_and_kept_beside_the_infrared_ones() {
        let folder = tempdir().unwrap();
        let city = City::of([Ok(of_colour(RED))]);
        for _ in 0..2 {
            assert_eq!(fetched(&city, folder.path()).unwrap(), Some(RED));
        }
        assert_eq!(fs::read(stored(folder.path())).unwrap(), of_colour(RED));
        // nothing is left of the writing
        let beside = fs::read_dir(stored(folder.path()).parent().unwrap()).unwrap();
        assert_eq!(beside.count(), 1);
    }

    #[test]
    fn a_tile_of_the_store_makes_no_request() {
        let folder = tempdir().unwrap();
        store(folder.path(), &of_colour(BLUE));
        assert_eq!(fetched(&City::of([]), folder.path()).unwrap(), Some(BLUE));
        // and an empty file says that the City has none
        store(folder.path(), b"");
        assert_eq!(fetched(&City::of([]), folder.path()).unwrap(), None);
    }

    #[test]
    fn a_reply_that_is_no_image_is_not_kept() {
        // an image that does not pack small, so that half of the bytes lack some of it
        let noise: Vec<u8> = (0..3 * 64 * 64u32)
            .map(|k| (k.wrapping_mul(2_654_435_761) >> 13) as u8)
            .collect();
        let whole = png(64, &noise);
        let half = whole[..whole.len() / 2].to_vec();
        for answer in [b"<html>try later</html>".to_vec(), half, Vec::new()] {
            let folder = tempdir().unwrap();
            let city = City::of([Ok(answer), Ok(of_colour(RED))]);
            let why = fetched(&city, folder.path()).unwrap_err().to_string();
            assert!(why.contains("not an image"), "{why}");
            assert!(!stored(folder.path()).exists());
            assert_eq!(fetched(&city, folder.path()).unwrap(), Some(RED));
        }
    }

    #[test]
    fn a_place_without_a_photo_is_kept_as_an_empty_file_and_not_asked_again() {
        let folder = tempdir().unwrap();
        let city = City::of([Err(FetchError::Status(204))]);
        for _ in 0..2 {
            assert_eq!(fetched(&city, folder.path()).unwrap(), None);
        }
        assert_eq!(fs::read(stored(folder.path())).unwrap(), b"");
        // a server that is ill says nothing of the photo
        let folder = tempdir().unwrap();
        let city = City::of([Err(FetchError::Status(503))]);
        assert!(fetched(&city, folder.path()).is_err());
        assert!(!stored(folder.path()).exists());
    }

    #[test]
    fn a_year_the_city_does_not_have_yet_leaves_nothing_and_is_asked_again() {
        let folder = tempdir().unwrap();
        let city = City::of([Err(FetchError::Status(404)), Ok(of_colour(RED))]);
        assert_eq!(fetched(&city, folder.path()).unwrap(), None);
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 0);
        assert_eq!(fetched(&city, folder.path()).unwrap(), Some(RED));
    }

    #[test]
    fn a_broken_tile_of_the_store_is_fetched_again() {
        let folder = tempdir().unwrap();
        store(folder.path(), &of_colour(RED)[..20]);
        let city = City::of([Ok(of_colour(BLUE))]);
        assert_eq!(fetched(&city, folder.path()).unwrap(), Some(BLUE));
        assert_eq!(city.left(), 0);
    }

    #[test]
    fn two_buildings_over_the_same_tiles_fetch_each_once() {
        /// Answers once both calls have begun.
        struct Counted {
            asked: Mutex<Vec<String>>,
            begun: Mutex<[bool; 2]>,
            begins: Condvar,
        }
        impl Fetch for Counted {
            fn get(&self, url: &str) -> std::result::Result<Vec<u8>, FetchError> {
                self.asked.lock().unwrap().push(url.to_owned());
                let begun = self.begun.lock().unwrap();
                drop(self.begins.wait_while(begun, |begun| *begun != [true; 2]));
                Ok(of_colour(RED))
            }
        }
        let (site, frame) = building();
        // the neighbour stands 5 m further on
        let mut beside = site.clone();
        beside.shift[0] += 5.0;
        let web = Counted {
            asked: Mutex::default(),
            begun: Mutex::default(),
            begins: Condvar::new(),
        };
        let (folder, fetches) = (tempdir().unwrap(), Fetches::default());
        let tiles = |site| -> std::collections::BTreeSet<TileAt> {
            let under = tiles_under(&corners(site, &frame, 90.0));
            under.into_iter().collect()
        };
        thread::scope(|scope| {
            for (k, site) in [&site, &beside].into_iter().enumerate() {
                let (web, fetches, frame, folder) = (&web, &fetches, &frame, folder.path());
                scope.spawn(move || {
                    let gone = || {
                        web.begun.lock().unwrap()[k] = true;
                        web.begins.notify_all();
                        false
                    };
                    let caller = Caller {
                        gone: &gone,
                        notice: None,
                    };
                    let with = (web as &dyn Fetch, fetches);
                    let found = fetch_tiles(site, frame, 2023, folder, 90.0, with, caller);
                    assert_eq!(found.unwrap().unwrap().missing, 0);
                });
            }
        });
        let asked = web.asked.into_inner().unwrap().len();
        assert_eq!(asked, tiles(&site).union(&tiles(&beside)).count());
    }

    /// A building of 20 m on a side, whose photo stands 10 m to the east of its footprint.
    fn building() -> (SiteInMap, Frame) {
        let [x, y] = [52815.0, 28415.0];
        let site = SiteInMap {
            bid: "made".into(),
            ground_m: 0.0,
            shift: [10.0, 0.0],
            shift_doubted: false,
            origin: [x, y],
            footprint: vec![vec![
                [x - 10.0, y - 10.0],
                [x + 10.0, y - 10.0],
                [x + 10.0, y + 10.0],
                [x - 10.0, y + 10.0],
            ]],
            neighbours: vec![],
            lots: vec![],
        };
        let frame = Frame {
            origin: [x, y],
            angle_deg: 0.0,
        };
        (site, frame)
    }

    /// A caller that waits for its photo and is told nothing.
    fn stays() -> Caller<'static> {
        Caller {
            gone: &|| false,
            notice: None,
        }
    }

    /// The photo of 2023 to 2 m past the building, none when no tile has any.
    fn photo(
        site: &SiteInMap,
        frame: &Frame,
        folder: &Path,
        fetch: &dyn Fetch,
    ) -> Result<(Option<Picture>, Fetched)> {
        let with = (fetch, &Fetches::default());
        let fetched = fetch_tiles(site, frame, 2023, folder, 2.0, with, stays())?.unwrap();
        let has_some = fetched.missing < fetched.tiles;
        let picture = has_some.then(|| draw(site, frame, &fetched, folder));
        Ok((picture, fetched))
    }

    #[test]
    fn a_turned_photo_has_all_the_tiles_it_shows_and_no_others() {
        let (site, mut frame) = building();
        for angle_deg in [0.0, 30.0, 45.0, -20.0] {
            frame.angle_deg = angle_deg;
            let margin = 60.0;
            let under = tiles_under(&corners(&site, &frame, margin));
            let mut shown = std::collections::BTreeSet::new();
            let bounds = site.in_frame(&frame).footprint.bounds().unwrap();
            let steps = |low: f64, high: f64| {
                let count = ((high - low + 2.0 * margin) / 0.5).round() as usize;
                (0..=count).map(move |k| low - margin + 0.5 * k as f64)
            };
            for x in steps(bounds[0], bounds[2]) {
                for y in steps(bounds[1], bounds[3]) {
                    let [x, y] = in_photo(&site, &frame, [x, y]);
                    shown.insert([
                        ((x + HALF_WORLD_M) / TILE_M) as u32,
                        ((HALF_WORLD_M - y) / TILE_M) as u32,
                    ]);
                }
            }
            assert!(shown.iter().all(|at| under.contains(at)), "{angle_deg}");
            // one more may be touched at a corner
            assert!(
                under.len() <= shown.len() + 1,
                "{angle_deg}: {under:?} {shown:?}"
            );
        }
    }

    #[test]
    fn as_many_tiles_are_fetched_at_once_as_a_server_may_and_no_more() {
        /// Answers once `FETCHES` ask together.
        struct Together {
            all: Barrier,
            asking: Mutex<[usize; 2]>,
        }
        impl Fetch for Together {
            fn get(&self, _: &str) -> std::result::Result<Vec<u8>, FetchError> {
                let count = |by: isize| {
                    let mut asking = self.asking.lock().unwrap();
                    asking[0] = asking[0].strict_add_signed(by);
                    asking[1] = asking[1].max(asking[0]);
                };
                count(1);
                self.all.wait();
                count(-1);
                Ok(of_colour(RED))
            }
        }
        let (site, frame) = building();
        let web = Together {
            all: Barrier::new(FETCHES),
            asking: Mutex::default(),
        };
        let fetches = Fetches::default();
        // two photos that take as many tiles each: a whole number of rounds together
        let folder = tempdir().unwrap();
        let margin = 90.0;
        let tiles = tiles_under(&corners(&site, &frame, margin)).len();
        assert_eq!((2 * tiles) % FETCHES, 0, "{tiles}");
        thread::scope(|scope| {
            for year in [2023, 2025] {
                let path = folder.path();
                let (site, frame, with) = (&site, &frame, (&web as &dyn Fetch, &fetches));
                scope.spawn(move || {
                    fetch_tiles(site, frame, year, path, margin, with, stays()).unwrap()
                });
            }
        });
        assert_eq!(web.asking.into_inner().unwrap(), [0, FETCHES]);
    }

    #[test]
    fn a_photo_nobody_waits_for_is_not_fetched() {
        let (site, frame) = building();
        let folder = tempdir().unwrap();
        let with = (&City::of([]) as &dyn Fetch, &Fetches::default());
        let caller = Caller {
            gone: &|| true,
            notice: None,
        };
        let fetched = fetch_tiles(&site, &frame, 2023, folder.path(), 2.0, with, caller);
        assert_eq!(fetched.unwrap(), None);
    }

    /// Tiles whose pixels say where they are: red grows to the east, green to the south.
    struct Ruled;

    impl Fetch for Ruled {
        fn get(&self, _: &str) -> std::result::Result<Vec<u8>, FetchError> {
            let rgb = (0..256 * 256u32).flat_map(|k| [(k % 256) as u8, (k / 256) as u8, 0]);
            Ok(png(256, &rgb.collect::<Vec<u8>>()))
        }
    }

    #[test]
    fn the_photo_stands_where_the_survey_does() {
        let (site, frame) = building();
        let folder = tempdir().unwrap();
        let tiles = Tiles {
            year: 2023,
            store: folder.path(),
            read: RefCell::default(),
        };
        let (picture, fetched) = photo(&site, &frame, folder.path(), &Ruled).unwrap();
        assert_eq!((fetched.missing, picture.is_some()), (0, true));
        // the middle of the footprint is 10 m further east in the photo
        let there = from_7131([frame.origin[0] + 10.0, frame.origin[1]]);
        let [across, down] = [there[0] + HALF_WORLD_M, HALF_WORLD_M - there[1]]
            .map(|metres| (metres / TILE_M).fract() * 256.0);
        let colour = tiles.colour(there).unwrap();
        assert_eq!(colour, [across as u8, down as u8, 0]);
        let picture = picture.unwrap();
        let shown = picture.rgb.as_chunks::<3>().0;
        let is_there = |pixel: &[u8; 3]| {
            pixel[0].abs_diff(colour[0]) <= 1 && pixel[1].abs_diff(colour[1]) <= 1 && pixel[2] == 0
        };
        assert!(shown.iter().any(is_there));
    }

    #[test]
    fn no_photo_that_year_is_none_and_a_failure_is_told() {
        let (site, frame) = building();
        struct Says(FetchError);
        impl Fetch for Says {
            fn get(&self, _: &str) -> std::result::Result<Vec<u8>, FetchError> {
                Err(self.0.clone())
            }
        }
        let asked = |why| photo(&site, &frame, tempdir().unwrap().path(), &Says(why));
        let (picture, fetched) = asked(FetchError::Status(404)).unwrap();
        assert_eq!((picture, fetched.missing), (None, fetched.tiles));
        let why = asked(FetchError::Status(500)).unwrap_err().to_string();
        assert!(why.contains("the server answered 500"), "{why}");
    }
}
