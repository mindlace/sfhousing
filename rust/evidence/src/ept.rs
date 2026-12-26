//! A reader of Entwine Point Tiles in EPSG:3857 with LAZ nodes. The cache is laid out as the Python
//! has it (pipeline/lidar-raster/sfh_lidar/ept.py), which shares it: `ept.json`, `h/<key>.json` and
//! `n/<key>.laz`.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::Deserialize;
use serde::de::DeserializeOwned;

use crate::{Error, Fetch, Result};

const ROOT: &str = "0-0-0-0";
/// A hierarchy entry that says the node's own file has it and all below it.
const ELSEWHERE: i64 = -1;

/// One survey, and the files of it that are on this machine.
pub struct Ept {
    base: String,
    files: Files,
    /// The survey's cube: x0, y0, z0, x1, y1, z1.
    bounds: [f64; 6],
    hierarchy: Mutex<Hierarchy>,
}

/// Points by node, as far as it has been loaded.
type Hierarchy = HashMap<Node, i64>;

/// A node's place in the tree; its key is `depth-x-y-z`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct Node {
    depth: u32,
    x: u64,
    y: u64,
    z: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Meta {
    data_type: String,
    srs: Srs,
    bounds: [f64; 6],
}

#[derive(Deserialize)]
struct Srs {
    horizontal: Option<String>,
}

impl Ept {
    /// The survey whose `ept.json` is at `url`, its files kept under `cache`.
    pub fn open(url: &str, cache: &Path, fetch: Arc<dyn Fetch>) -> Result<Ept> {
        let files = Files {
            cache: cache.to_owned(),
            fetch,
            asked: Mutex::default(),
        };
        let path = files.path_of(url, "ept.json")?;
        let meta: Meta = read_json(&path)?;
        if meta.data_type != "laszip" {
            let why = format!("the points are {}, not laszip", meta.data_type);
            return Err(Error::file(&path, why));
        }
        if meta.srs.horizontal.as_deref() != Some("3857") {
            let found = meta.srs.horizontal.as_deref().unwrap_or("nothing");
            let why = format!("the points are in {found}, not EPSG:3857");
            return Err(Error::file(&path, why));
        }
        let ept = Ept {
            base: url.rsplit_once('/').map_or("", |(base, _)| base).to_owned(),
            files,
            bounds: meta.bounds,
            hierarchy: Mutex::default(),
        };
        ept.load(&mut locked(&ept.hierarchy), ROOT)?;
        Ok(ept)
    }

    /// The nodes with points whose squares meet the box (x0, y0, x1, y1 in EPSG:3857), their keys
    /// sorted as text.
    pub fn nodes_for(&self, bbox: [f64; 4]) -> Result<Vec<String>> {
        let mut hierarchy = locked(&self.hierarchy);
        let mut found = Vec::new();
        let mut left = vec![Node {
            depth: 0,
            x: 0,
            y: 0,
            z: 0,
        }];
        while let Some(node) = left.pop() {
            let Some(&count) = hierarchy.get(&node) else {
                continue;
            };
            let [x0, y0, x1, y1] = self.square_of(node);
            if x1 < bbox[0] || x0 > bbox[2] || y1 < bbox[1] || y0 > bbox[3] {
                continue;
            }
            let count = if count == ELSEWHERE {
                self.load(&mut hierarchy, &node.key())?;
                hierarchy.get(&node).copied().unwrap_or(0)
            } else {
                count
            };
            if count > 0 {
                found.push(node.key());
            }
            left.extend(node.children());
        }
        found.sort();
        Ok(found)
    }

    /// The node's LAZ file, downloaded unless the cache has it.
    pub fn node_path(&self, key: &str) -> Result<PathBuf> {
        let url = format!("{}/ept-data/{key}.laz", self.base);
        self.files.path_of(&url, &format!("n/{key}.laz"))
    }

    fn square_of(&self, node: Node) -> [f64; 4] {
        let [x0, y0, _, x1, ..] = self.bounds;
        let side = (x1 - x0) / 2f64.powi(node.depth as i32);
        let (x, y) = (x0 + node.x as f64 * side, y0 + node.y as f64 * side);
        [x, y, x + side, y + side]
    }

    /// Adds what the hierarchy file of `key` holds.
    fn load(&self, hierarchy: &mut Hierarchy, key: &str) -> Result<()> {
        let url = format!("{}/ept-hierarchy/{key}.json", self.base);
        let path = self.files.path_of(&url, &format!("h/{key}.json"))?;
        for (key, count) in read_json::<HashMap<String, i64>>(&path)? {
            let node = Node::from_key(&key)
                .ok_or_else(|| Error::file(&path, format!("{key} is no node's key")))?;
            hierarchy.insert(node, count);
        }
        Ok(())
    }
}

impl Node {
    fn from_key(key: &str) -> Option<Node> {
        let mut parts = key.split('-');
        let node = Node {
            depth: parts.next()?.parse().ok()?,
            x: parts.next()?.parse().ok()?,
            y: parts.next()?.parse().ok()?,
            z: parts.next()?.parse().ok()?,
        };
        parts.next().is_none().then_some(node)
    }

    fn key(self) -> String {
        format!("{}-{}-{}-{}", self.depth, self.x, self.y, self.z)
    }

    fn children(self) -> impl Iterator<Item = Node> {
        (0..8).map(move |child| Node {
            depth: self.depth + 1,
            x: 2 * self.x + (child & 1),
            y: 2 * self.y + (child >> 1 & 1),
            z: 2 * self.z + (child >> 2),
        })
    }
}

/// The cache's files, each downloaded when it is first asked for.
struct Files {
    cache: PathBuf,
    fetch: Arc<dyn Fetch>,
    /// One lock a missing file, so that threads that want the same one wait for a single download.
    asked: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl Files {
    fn path_of(&self, url: &str, name: &str) -> Result<PathBuf> {
        let path = self.cache.join(name);
        if path.exists() {
            return Ok(path);
        }
        let file = Arc::clone(locked(&self.asked).entry(name.to_owned()).or_default());
        let _alone = locked(&file);
        if !path.exists() {
            let bytes = self.fetch.get(url).map_err(|why| Error::Fetch {
                url: url.to_owned(),
                why,
            })?;
            write_whole(&path, &bytes).map_err(|why| Error::file(&path, why))?;
        }
        Ok(path)
    }
}

/// Writes beside the name and renames, so that the name never has part of a file. Other programs
/// download into the same cache, hence the process in the temporary name.
fn write_whole(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static WRITTEN: AtomicU64 = AtomicU64::new(0);
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    let mut part = path.as_os_str().to_owned();
    let nth = WRITTEN.fetch_add(1, Ordering::Relaxed);
    part.push(format!(".part.{}.{nth}", process::id()));
    let written = fs::write(&part, bytes).and_then(|()| fs::rename(&part, path));
    if written.is_err() {
        // the first error is the one to tell; there may be no file to remove
        let _ = fs::remove_file(&part);
    }
    written
}

fn read_json<T: DeserializeOwned>(path: &Path) -> Result<T> {
    let bytes = fs::read(path).map_err(|why| Error::file(path, why))?;
    serde_json::from_slice(&bytes).map_err(|why| Error::file(path, why))
}

/// A thread that panicked with the lock leaves nothing half done: entries are only ever added.
fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use std::sync::Barrier;
    use std::thread;

    use tempfile::tempdir;

    use super::*;
    use crate::testing::Served;

    const URL: &str = "https://survey.test/city/ept.json";
    const META: &str = r#"{"dataType": "laszip", "srs": {"horizontal": "3857"},
        "bounds": [0, 0, 0, 8, 8, 8]}"#;

    fn survey() -> Served {
        Served::of([
            (URL, META),
            (
                "https://survey.test/city/ept-hierarchy/0-0-0-0.json",
                r#"{"0-0-0-0": 5, "1-0-0-0": -1, "1-1-0-0": -1, "1-0-1-0": 0, "2-0-2-0": 6}"#,
            ),
            (
                "https://survey.test/city/ept-hierarchy/1-0-0-0.json",
                r#"{"1-0-0-0": 3, "2-0-0-0": 4, "2-1-1-0": 2}"#,
            ),
            ("https://survey.test/city/ept-data/1-0-0-0.laz", "a node"),
        ])
    }

    #[test]
    fn a_part_of_the_hierarchy_is_loaded_where_the_box_reaches_it() {
        let cache = tempdir().unwrap();
        let served = Arc::new(survey());
        let ept = Ept::open(URL, cache.path(), served.clone()).unwrap();
        let near = [0.5, 0.5, 1.0, 1.0];
        assert_eq!(
            ept.nodes_for(near).unwrap(),
            ["0-0-0-0", "1-0-0-0", "2-0-0-0"]
        );
        assert!(cache.path().join("h/1-0-0-0.json").exists());
        // the other part, past the box, was not asked for; nor is anything asked for twice
        let asked = served.asked().len();
        assert_eq!(asked, 3);
        ept.nodes_for(near).unwrap();
        assert_eq!(served.asked().len(), asked);
        // a node with no points is passed through and not named
        assert_eq!(
            ept.nodes_for([0.5, 4.5, 1.0, 5.0]).unwrap(),
            ["0-0-0-0", "2-0-2-0"]
        );
    }

    #[test]
    fn a_second_reader_asks_for_nothing_the_cache_holds() {
        let cache = tempdir().unwrap();
        let near = [0.5, 0.5, 1.0, 1.0];
        let first = Ept::open(URL, cache.path(), Arc::new(survey())).unwrap();
        let keys = first.nodes_for(near).unwrap();
        let none = Arc::new(Served::of([]));
        let second = Ept::open(URL, cache.path(), none.clone()).unwrap();
        assert_eq!(second.nodes_for(near).unwrap(), keys);
        assert!(none.asked().is_empty());
    }

    #[test]
    fn a_missing_node_asked_for_by_eight_threads_is_fetched_once() {
        let cache = tempdir().unwrap();
        let served = Arc::new(survey());
        let ept = Ept::open(URL, cache.path(), served.clone()).unwrap();
        let before = served.asked().len();
        let together = Barrier::new(8);
        thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    together.wait();
                    let path = ept.node_path("1-0-0-0").unwrap();
                    assert_eq!(fs::read(path).unwrap(), b"a node");
                });
            }
        });
        assert_eq!(served.asked().len(), before + 1);
        let names = fs::read_dir(cache.path().join("n")).unwrap();
        assert_eq!(names.count(), 1);
    }

    #[test]
    fn a_fetch_that_fails_leaves_no_file() {
        let cache = tempdir().unwrap();
        let ept = Ept::open(URL, cache.path(), Arc::new(survey())).unwrap();
        let refused = ept.node_path("2-0-0-0").unwrap_err();
        assert!(refused.to_string().contains("ept-data/2-0-0-0.laz"));
        assert!(!cache.path().join("n/2-0-0-0.laz").exists());
        let names = fs::read_dir(cache.path().join("n"));
        assert_eq!(names.map_or(0, |names| names.count()), 0);
    }

    #[test]
    fn a_survey_of_another_kind_is_refused() {
        for (wrong, why) in [
            (META.replace("laszip", "binary"), "binary"),
            (META.replace("3857", "7131"), "7131"),
        ] {
            let cache = tempdir().unwrap();
            let served = Served::of([(URL, wrong.as_str())]);
            let refused = Ept::open(URL, cache.path(), Arc::new(served))
                .err()
                .unwrap();
            assert!(refused.to_string().contains(why), "{refused}");
        }
    }
}
