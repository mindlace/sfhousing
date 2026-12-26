//! The shape files of a worktree. A command reads its file here, once, and passes the text on: the
//! file may change while it works.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use sfh_measure::Frame;

use crate::{Error, Result};

/// Where a worktree has them.
const TOWERS_DIR: &str = "pipeline/towers";

pub fn folder(worktree: &Path) -> PathBuf {
    worktree.join(TOWERS_DIR)
}

/// What is in the file of that name, as it is now.
pub fn read(worktree: &Path, name: &str) -> Result<String> {
    // Joined to the folder, one with a slash would lead out of it.
    if name.is_empty() || name.starts_with('.') || name.contains('/') {
        return Err(Error::new(format!("\"{name}\" is no shape file's name")));
    }
    let path = folder(worktree).join(name);
    fs::read_to_string(&path).map_err(Error::at(&path))
}

/// The names and buildings of the files there are, `<lot>_<building>.json` each, in the names' order.
pub fn all(worktree: &Path) -> Result<Vec<(String, String)>> {
    let folder = folder(worktree);
    let mut found = Vec::new();
    for entry in fs::read_dir(&folder).map_err(Error::at(&folder))? {
        let name = entry.map_err(Error::at(&folder))?.file_name();
        let name = name.to_string_lossy().into_owned();
        let bid = name.strip_suffix(".json").and_then(|of| of.split_once('_'));
        if let Some((_, bid)) = bid {
            let bid = bid.to_owned();
            found.push((name, bid));
        }
    }
    found.sort();
    Ok(found)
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
    use super::*;

    #[test]
    fn a_file_is_named_and_not_pointed_at() {
        let tree = tempfile::tempdir().unwrap();
        let folder = folder(tree.path());
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("L1_b1.json"), "{}").unwrap();
        fs::write(folder.join("README.md"), "").unwrap();
        fs::write(tree.path().join("secret.json"), "{}").unwrap();
        assert_eq!(read(tree.path(), "L1_b1.json").unwrap(), "{}");
        for name in ["../../secret.json", "/etc/hosts", "", ".hidden"] {
            let why = read(tree.path(), name).unwrap_err().to_string();
            assert!(why.contains("is no shape file's name"), "{name}: {why}");
        }
        let why = read(tree.path(), "none.json").unwrap_err().to_string();
        assert!(why.contains("pipeline/towers/none.json"), "{why}");
        assert_eq!(
            all(tree.path()).unwrap(),
            [("L1_b1.json".into(), "b1".into())]
        );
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
