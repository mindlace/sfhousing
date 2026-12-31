//! The shape files of a worktree. A command reads its file here, once, and passes the text on: the
//! file may change while it works.

use std::fs::{self, OpenOptions};
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use rustix::fs::OFlags;
use serde::Deserialize;
use sfh_measure::Frame;

use crate::{Error, Result};

/// Where a worktree has them.
const TOWERS_DIR: &str = "pipeline/towers";
/// A shape file has to be under this; the largest there is has 0.31 MB. The worker holds the files
/// it reads to the same (`MOST_SHAPE_BYTES` in pipeline/assayer/buildings.ts).
pub const MOST_BYTES: u64 = 16_000_000;
/// The texts of one server's jobs, those that wait in line too, are together at most this, or one
/// file. A job past it waits for another to end.
const MOST_HELD_BYTES: u64 = 64_000_000;
/// How often a job that waits looks whether its client is still there.
const LOOK_EVERY: Duration = Duration::from_millis(250);

pub fn folder(worktree: &Path) -> PathBuf {
    worktree.join(TOWERS_DIR)
}

/// Counts the texts that a server's jobs hold.
#[derive(Default)]
pub struct Texts {
    held: Mutex<u64>,
    freed: Condvar,
}

/// A file's text, counted until it is dropped.
pub struct Text<'a> {
    pub text: String,
    bytes: u64,
    texts: &'a Texts,
}

impl Texts {
    /// What is in the file of that name, as it is now. None when the client left while others'
    /// texts took all the room.
    pub fn read(
        &self,
        worktree: &Path,
        name: &str,
        gone: &dyn Fn() -> bool,
    ) -> Result<Option<Text<'_>>> {
        let (path, file, bytes) = open(worktree, name)?;
        let mut held = self.held();
        while *held > 0 && *held + bytes > MOST_HELD_BYTES {
            if gone() {
                return Ok(None);
            }
            let waited = self.freed.wait_timeout(held, LOOK_EVERY);
            held = waited.unwrap_or_else(PoisonError::into_inner).0;
        }
        *held += bytes;
        drop(held);
        // from here on it is given back whatever fails
        let mut text = Text {
            text: String::new(),
            bytes,
            texts: self,
        };
        // it may grow while it is read
        let most = &mut file.take(MOST_BYTES);
        most.read_to_string(&mut text.text)
            .map_err(Error::at(&path))?;
        if text.text.len() as u64 == MOST_BYTES {
            return Err(too_large(&path));
        }
        Ok(Some(text))
    }

    fn held(&self) -> MutexGuard<'_, u64> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for Text<'_> {
    fn drop(&mut self) {
        *self.texts.held() -= self.bytes;
        self.texts.freed.notify_all();
    }
}

fn too_large(path: &Path) -> Error {
    let most = MOST_BYTES / 1_000_000;
    Error::new(format!(
        "{}: no shape file: it has {most} MB or more",
        path.display()
    ))
}

/// The file of that name and its length. Only a regular file is opened to be read: a pipe would
/// keep whoever reads it waiting, and a device may have no end.
fn open(worktree: &Path, name: &str) -> Result<(PathBuf, fs::File, u64)> {
    // Joined to the folder, one with a slash would lead out of it.
    if name.is_empty() || name.starts_with('.') || name.contains('/') {
        return Err(Error::new(format!("\"{name}\" is no shape file's name")));
    }
    let path = folder(worktree).join(name);
    let no_wait = OFlags::NONBLOCK.bits() as i32;
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(no_wait)
        .open(&path)
        .map_err(Error::at(&path))?;
    let is = file.metadata().map_err(Error::at(&path))?;
    if !is.is_file() {
        let why = format!("{}: no shape file: it is no regular file", path.display());
        return Err(Error::new(why));
    }
    if is.len() >= MOST_BYTES {
        return Err(too_large(&path));
    }
    Ok((path, file, is.len()))
}

/// The names and buildings of the files there are, `<lot>_<building>.json` each, in the names' order.
pub fn all(worktree: &Path) -> Result<Vec<(String, String)>> {
    let folder = folder(worktree);
    let mut found = Vec::new();
    for entry in fs::read_dir(&folder).map_err(Error::at(&folder))? {
        let name = entry.map_err(Error::at(&folder))?.file_name();
        let name = name.to_string_lossy().into_owned();
        if let Some(bid) = bid_of(&name) {
            let bid = bid.to_owned();
            found.push((name, bid));
        }
    }
    found.sort();
    Ok(found)
}

/// The building that a file's name gives.
pub fn bid_of(name: &str) -> Option<&str> {
    let (_, bid) = name.strip_suffix(".json")?.split_once('_')?;
    Some(bid)
}

/// A line that says something of a file or a building, its name first and once.
pub fn told_of(name: &str, why: &str) -> String {
    let why = why.trim_end();
    if why.starts_with(name) {
        format!("{why}\n")
    } else {
        format!("{name}: {why}\n")
    }
}

/// What the evidence is read by.
#[derive(Debug, Clone, PartialEq)]
pub struct Head {
    pub frame: Frame,
    /// The buildings that the file stands for besides its own.
    pub replaces: Vec<String>,
}

/// None of a text that a worker finds no frame in either. All else about it is the worker's to say.
pub fn head(text: &str) -> Option<Head> {
    #[derive(Deserialize)]
    struct Read {
        frame: ReadFrame,
        #[serde(default)]
        replaces: Vec<Replaced>,
    }
    #[derive(Deserialize)]
    struct ReadFrame {
        origin: [f64; 2],
        angle: f64,
    }
    #[derive(Deserialize)]
    struct Replaced {
        bid: String,
    }
    let read: Read = serde_json::from_str(text).ok()?;
    Some(Head {
        frame: Frame {
            origin: read.frame.origin,
            angle_deg: read.frame.angle,
        },
        replaces: read.replaces.into_iter().map(|one| one.bid).collect(),
    })
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::symlink;

    use super::*;

    #[test]
    fn a_file_is_named_and_not_pointed_at() {
        let tree = tempfile::tempdir().unwrap();
        let folder = folder(tree.path());
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("L1_b1.json"), "{}").unwrap();
        fs::write(folder.join("README.md"), "").unwrap();
        fs::write(tree.path().join("secret.json"), "{}").unwrap();
        let texts = Texts::default();
        let read = |name: &str| {
            let read = texts.read(tree.path(), name, &|| false);
            read.map(|text| text.unwrap().text.clone())
        };
        assert_eq!(read("L1_b1.json").unwrap(), "{}");
        for name in ["../../secret.json", "/etc/hosts", "", ".hidden"] {
            let why = read(name).unwrap_err().to_string();
            assert!(why.contains("is no shape file's name"), "{name}: {why}");
        }
        let why = read("none.json").unwrap_err().to_string();
        assert!(why.contains("pipeline/towers/none.json"), "{why}");
        assert_eq!(
            all(tree.path()).unwrap(),
            [("L1_b1.json".into(), "b1".into())]
        );
    }

    #[test]
    fn the_name_of_a_city_building_gives_its_id() {
        let tree = tempfile::tempdir().unwrap();
        let folder = folder(tree.path());
        fs::create_dir_all(&folder).unwrap();
        let name = "0123004_city-0143795.json";
        fs::write(folder.join(name), "{}").unwrap();
        let named = (name.to_owned(), "city-0143795".to_owned());
        assert_eq!(all(tree.path()).unwrap(), vec![named]);
    }

    #[test]
    fn only_a_regular_file_of_a_size_is_read() {
        let tree = tempfile::tempdir().unwrap();
        let folder = folder(tree.path());
        fs::create_dir_all(folder.join("L1_folder.json")).unwrap();
        let pipe = tree.path().join("pipe");
        let made = std::process::Command::new("mkfifo").arg(&pipe).status();
        assert!(made.unwrap().success());
        symlink(&pipe, folder.join("L1_pipe.json")).unwrap();
        symlink("/dev/zero", folder.join("L1_device.json")).unwrap();
        // with nothing in it, and so no room on the disk
        let large = fs::File::create(folder.join("L1_large.json")).unwrap();
        large.set_len(MOST_BYTES).unwrap();
        let texts = Texts::default();
        for (name, said) in [
            ("L1_folder.json", "it is no regular file"),
            ("L1_pipe.json", "it is no regular file"),
            ("L1_device.json", "it is no regular file"),
            ("L1_large.json", "it has 16 MB or more"),
        ] {
            let read = texts.read(tree.path(), name, &|| false);
            let why = read.err().unwrap().to_string();
            assert!(why.contains(name) && why.contains(said), "{why}");
        }
        assert_eq!(*texts.held(), 0);
    }

    #[test]
    fn the_texts_held_at_once_have_a_limit() {
        let tree = tempfile::tempdir().unwrap();
        let folder = folder(tree.path());
        fs::create_dir_all(&folder).unwrap();
        let text = " ".repeat(MOST_BYTES as usize - 1);
        fs::write(folder.join("L1_b1.json"), &text).unwrap();
        let texts = Texts::default();
        let read = |gone: bool| texts.read(tree.path(), "L1_b1.json", &|| gone).unwrap();
        let mut held: Vec<Text> = (0..4).map(|_| read(false).unwrap()).collect();
        // there is no room for a fifth until one is let go
        assert!(read(true).is_none());
        held.pop();
        assert_eq!(read(true).unwrap().text.len(), text.len());
    }

    #[test]
    fn the_frame_and_the_replaced_buildings_are_read_whatever_else_is_there() {
        let text = r#"{"bid": 5, "frame": {"crs": "EPSG:7131", "origin": [1.5, 2], "angle": -3},
            "replaces": [{"bid": "b2", "why": "one building"}]}"#;
        let frame = Frame {
            origin: [1.5, 2.0],
            angle_deg: -3.0,
        };
        let replaces = vec!["b2".to_owned()];
        assert_eq!(head(text), Some(Head { frame, replaces }));
        assert_eq!(head(&text[..60]), None);
        assert_eq!(head(r#"{"frame": {"origin": [1], "angle": 0}}"#), None);
    }
}
