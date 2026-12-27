//! What the tools in Python before these answered, and what they were asked: the goldens
//! (docs/dev/assayer.md).

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use sfh_evidence::{Ept, SURVEY_URL, Web, cache_root};
use sfh_measure::{Frame, NeighbourInMap, SiteInMap, Triangle, read_mesh};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    bid: String,
    ground_m: f64,
    shift: [f64; 2],
    frame: RequestFrame,
    footprint: Vec<Vec<[f64; 2]>>,
    neighbours: Vec<NeighbourInMap>,
}

#[derive(Deserialize)]
struct RequestFrame {
    origin: [f64; 2],
    angle: f64,
}

/// The folder that is committed, with buildings.json and twelve small buildings.
pub fn committed() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../golden")
}

/// Every building's line of buildings.json.
pub fn lines<T: DeserializeOwned>() -> Vec<T> {
    serde_json::from_slice(&fs::read(committed().join("buildings.json")).unwrap()).unwrap()
}

/// The shared survey; none, and a line that says so, where it was never downloaded.
pub fn survey() -> Option<Ept> {
    let cache = cache_root().unwrap().join("ept");
    if !cache.join("ept.json").exists() {
        // past the test's own output, which is not shown of a test that passes
        let _ = writeln!(io::stderr(), "not run: {} has no ept.json", cache.display());
        return None;
    }
    Some(Ept::open(SURVEY_URL, &cache, Arc::new(Web)).unwrap())
}

/// Where the building of the folder's request stands, and its frame.
pub fn request(folder: &Path) -> (SiteInMap, Frame) {
    let bytes = fs::read(folder.join("request.json")).unwrap();
    let asked: Request = serde_json::from_slice(&bytes).unwrap();
    let frame = Frame {
        origin: asked.frame.origin,
        angle_deg: asked.frame.angle,
    };
    let site = SiteInMap {
        bid: asked.bid,
        ground_m: asked.ground_m,
        shift: asked.shift,
        shift_doubted: false,
        origin: asked.frame.origin,
        footprint: asked.footprint,
        neighbours: asked.neighbours,
        lots: vec![],
    };
    (site, frame)
}

#[allow(dead_code)] // same_points and counts read none
pub fn mesh(path: &Path) -> Vec<Triangle> {
    read_mesh(&fs::read(path).unwrap()).unwrap()
}
