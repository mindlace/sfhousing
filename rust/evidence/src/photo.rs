//! The City's aerial photos of a building from above, turned into its frame. Only tile.sf.gov is
//! asked for them.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::io::Cursor;
use std::path::Path;
use std::rc::Rc;

use png::{ColorType, Decoder, Transformations};
use sfh_measure::{Frame, Picture, SiteInMap, over_photo};

use crate::ept::write_whole;
use crate::{Error, Fetch, FetchError, Result, from_7131};

const ZOOM: u32 = 19;
/// Half the width of EPSG:3857's square, in its metres.
const HALF_WORLD_M: f64 = 20037508.342789244;
/// A tile's side in the same.
const TILE_M: f64 = 2.0 * HALF_WORLD_M / (1u32 << ZOOM) as f64;

/// The photo of the year with the footprint on it, to `margin` metres past the footprint; none when
/// the City has none here. The tiles are kept in `tiles`.
///
/// The photo stands where the survey does, so the building's shift is taken off.
pub fn draw(
    site: &SiteInMap,
    frame: &Frame,
    year: u32,
    tiles: &Path,
    margin: f64,
    fetch: &dyn Fetch,
) -> Result<Option<Picture>> {
    let kept = Tiles {
        year,
        folder: tiles,
        fetch,
        read: RefCell::default(),
        failed: RefCell::default(),
    };
    let in_frame = site.in_frame(frame);
    let title = format!("City and County of San Francisco aerial, p{year}_rgb8cm");
    let picture = over_photo(&in_frame, frame.angle_deg, margin, &title, |place| {
        let [east, north] = frame.to_map(place);
        kept.colour(from_7131([east + site.shift[0], north + site.shift[1]]))
    });
    if let Some(why) = kept.failed.into_inner() {
        return Err(why);
    }
    let has_photo = kept.read.borrow().values().any(Option::is_some);
    Ok(has_photo.then_some(picture))
}

/// A tile's place in the City's map: columns from the west, rows from the north.
type TileAt = [u32; 2];

/// The tiles of a year that a picture needs, each read when its first pixel is asked for.
struct Tiles<'a> {
    year: u32,
    folder: &'a Path,
    fetch: &'a dyn Fetch,
    /// None where the City has no photo.
    read: RefCell<HashMap<TileAt, Option<Rc<Picture>>>>,
    /// The first failure, after which nothing more is fetched.
    failed: RefCell<Option<Error>>,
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
        if self.failed.borrow().is_some() {
            return None;
        }
        let tile = match tile(self.year, at, self.folder, self.fetch) {
            Ok(tile) => tile.map(Rc::new),
            Err(why) => {
                self.failed.replace(Some(why));
                None
            }
        };
        self.read.borrow_mut().insert(at, tile.clone());
        tile
    }
}

/// The tile's pixels, kept in the folder once they are known to be an image; none where the City has
/// no photo, which is asked again the next time.
fn tile(year: u32, [x, y]: TileAt, folder: &Path, fetch: &dyn Fetch) -> Result<Option<Picture>> {
    let path = folder.join(format!("p{year}_{ZOOM}_{x}_{y}"));
    if let Some(kept) = fs::read(&path).ok().and_then(|bytes| pixels_of(&bytes)) {
        return Ok(Some(kept));
    }
    let url = format!("https://tile.sf.gov/api/tiles/p{year}_rgb8cm/{ZOOM}/{x}/{y}");
    let bytes = match fetch.get(&url) {
        Ok(bytes) => bytes,
        Err(FetchError::Status(404)) => return Ok(None),
        Err(why) => return Err(Error::Fetch { url, why }),
    };
    let Some(pixels) = pixels_of(&bytes) else {
        let why = FetchError::Other("not an image: try again later".to_owned());
        return Err(Error::Fetch { url, why });
    };
    write_whole(&path, &bytes).map_err(|why| Error::file(&path, why))?;
    Ok(Some(pixels))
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
    use std::sync::Mutex;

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

    fn count_in(folder: &Path) -> usize {
        fs::read_dir(folder).unwrap().count()
    }

    #[test]
    fn a_tile_is_fetched_once() {
        let folder = tempdir().unwrap();
        let city = City::of([Ok(of_colour(RED))]);
        for _ in 0..2 {
            assert_eq!(fetched(&city, folder.path()).unwrap(), Some(RED));
        }
        assert_eq!(count_in(folder.path()), 1);
        assert!(folder.path().join("p2023_19_1_2").exists());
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
            assert_eq!(count_in(folder.path()), 0);
            assert_eq!(fetched(&city, folder.path()).unwrap(), Some(RED));
        }
    }

    #[test]
    fn a_missing_tile_is_asked_for_again() {
        let folder = tempdir().unwrap();
        let city = City::of([Err(FetchError::Status(404)), Ok(of_colour(RED))]);
        assert_eq!(fetched(&city, folder.path()).unwrap(), None);
        assert_eq!(fetched(&city, folder.path()).unwrap(), Some(RED));
    }

    #[test]
    fn a_broken_tile_in_the_folder_is_fetched_again() {
        let folder = tempdir().unwrap();
        let city = City::of([Ok(of_colour(RED)), Ok(of_colour(BLUE))]);
        fetched(&city, folder.path()).unwrap();
        fs::write(folder.path().join("p2023_19_1_2"), "").unwrap();
        assert_eq!(fetched(&city, folder.path()).unwrap(), Some(BLUE));
        assert_eq!(city.left(), 0);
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
            folder: folder.path(),
            fetch: &Ruled,
            read: RefCell::default(),
            failed: RefCell::default(),
        };
        // the middle of the footprint is 10 m further east in the photo
        let there = from_7131([frame.origin[0] + 10.0, frame.origin[1]]);
        let [across, down] = [there[0] + HALF_WORLD_M, HALF_WORLD_M - there[1]]
            .map(|metres| (metres / TILE_M).fract() * 256.0);
        let colour = tiles.colour(there).unwrap();
        assert_eq!(colour, [across as u8, down as u8, 0]);
        let picture = draw(&site, &frame, 2023, folder.path(), 2.0, &Ruled);
        let picture = picture.unwrap().unwrap();
        let shown = picture.rgb.as_chunks::<3>().0;
        let is_there = |pixel: &[u8; 3]| {
            pixel[0].abs_diff(colour[0]) <= 1 && pixel[1].abs_diff(colour[1]) <= 1 && pixel[2] == 0
        };
        assert!(shown.iter().any(is_there));
    }

    #[test]
    fn no_photo_that_year_is_none_and_a_failure_is_told() {
        let (site, frame) = building();
        let folder = tempdir().unwrap();
        struct Says(FetchError);
        impl Fetch for Says {
            fn get(&self, _: &str) -> std::result::Result<Vec<u8>, FetchError> {
                Err(self.0.clone())
            }
        }
        let asked = |why| draw(&site, &frame, 2023, folder.path(), 2.0, &Says(why));
        assert_eq!(asked(FetchError::Status(404)).unwrap(), None);
        let why = asked(FetchError::Status(500)).unwrap_err().to_string();
        assert!(why.contains("the server answered 500"), "{why}");
    }
}
