use std::path::PathBuf;

use serde::Serialize;
use sfh_measure::{Draft, Frame, Measured};

/// What a Node worker is asked: `Ask` in pipeline/assayer/asks.ts, field by field, which also has
/// what it answers. `name` is a shape file's name and `text` what is in it; `towers_dir` holds the
/// others.
#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum Ask {
    Find {
        towers_dir: PathBuf,
        building: String,
    },
    Site {
        bid: String,
        replaces: Vec<String>,
    },
    Check {
        towers_dir: PathBuf,
        name: String,
        text: String,
    },
    Meshes {
        name: Option<String>,
        text: Option<String>,
        bid: String,
        frame: AskedFrame,
        want: Vec<Which>,
    },
    ScoreHold {
        towers_dir: PathBuf,
        name: String,
        text: String,
        stale: bool,
    },
    ScoreWrite {
        towers_dir: PathBuf,
        name: String,
        text: String,
        measured: Measured,
        dry_run: bool,
    },
    Fold {
        towers_dir: PathBuf,
        name: String,
        text: String,
    },
    ReviewHold {
        towers_dir: PathBuf,
        name: String,
        text: String,
    },
    /// The shapes in the files of those names, in the frame of this one.
    ReviewBeside {
        towers_dir: PathBuf,
        name: String,
        text: String,
        names: Vec<String>,
    },
    New {
        towers_dir: PathBuf,
        bid: String,
        draft: Draft,
    },
    List {
        towers_dir: PathBuf,
        building: Option<String>,
        json: bool,
    },
}

impl Ask {
    /// What the worker does, as an error names it.
    pub(crate) fn work(&self) -> &'static str {
        match self {
            Ask::Find { .. } => "the search for a building",
            Ask::Site { .. } => "the reading of a building's site",
            Ask::Check { .. } => "the mesh check",
            Ask::Meshes { .. } => "the making of the meshes",
            Ask::ScoreHold { .. } => "the check of a file's scores",
            Ask::ScoreWrite { .. } => "the writing of the scores",
            Ask::Fold { .. } => "the folding of a shape file",
            Ask::ReviewHold { .. } => "the reading of what a review is held to",
            Ask::ReviewBeside { .. } => "the making of the neighbours' meshes",
            Ask::New { .. } => "the making of a shape file",
            Ask::List { .. } => "the list of buildings",
        }
    }
}

/// A shape: what is drawn today, or the file's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Which {
    Today,
    Model,
}

/// A frame as a shape file has it.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct AskedFrame {
    crs: &'static str,
    origin: [f64; 2],
    angle: f64,
}

impl From<Frame> for AskedFrame {
    fn from(frame: Frame) -> AskedFrame {
        AskedFrame {
            crs: "EPSG:7131",
            origin: frame.origin,
            angle: frame.angle_deg,
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, to_value};

    use super::*;

    #[test]
    fn an_ask_has_the_names_the_worker_reads() {
        let frame = Frame {
            origin: [1.5, 2.5],
            angle_deg: -3.0,
        };
        let meshes = Ask::Meshes {
            name: None,
            text: None,
            bid: "b1".into(),
            frame: frame.into(),
            want: vec![Which::Today, Which::Model],
        };
        assert_eq!(
            to_value(meshes).unwrap(),
            json!({
                "kind": "meshes", "name": null, "text": null, "bid": "b1",
                "frame": { "crs": "EPSG:7131", "origin": [1.5, 2.5], "angle": -3.0 },
                "want": ["today", "model"]
            })
        );
        let new = Ask::New {
            towers_dir: "/tree/pipeline/towers".into(),
            bid: "b1".into(),
            draft: Draft {
                angle: 4.0,
                top_m: 9.5,
                bounds: [0.0, 1.0, 2.0, 3.0],
            },
        };
        assert_eq!(
            to_value(new).unwrap(),
            json!({
                "kind": "new", "towersDir": "/tree/pipeline/towers", "bid": "b1",
                "draft": { "angle": 4.0, "topM": 9.5, "bounds": [0.0, 1.0, 2.0, 3.0] }
            })
        );
        let fold = Ask::Fold {
            towers_dir: "/t".into(),
            name: "a.json".into(),
            text: "{}".into(),
        };
        assert_eq!(fold.work(), "the folding of a shape file");
        assert_eq!(
            to_value(fold).unwrap(),
            json!({ "kind": "fold", "towersDir": "/t", "name": "a.json", "text": "{}" })
        );
        let hold = Ask::ScoreHold {
            towers_dir: "/t".into(),
            name: "a.json".into(),
            text: "{}".into(),
            stale: true,
        };
        assert_eq!(
            to_value(hold).unwrap(),
            json!({
                "kind": "score-hold", "towersDir": "/t", "name": "a.json", "text": "{}",
                "stale": true
            })
        );
        let beside = Ask::ReviewBeside {
            towers_dir: "/t".into(),
            name: "a.json".into(),
            text: "{}".into(),
            names: vec!["b.json".into()],
        };
        assert_eq!(
            to_value(beside).unwrap(),
            json!({
                "kind": "review-beside", "towersDir": "/t", "name": "a.json", "text": "{}",
                "names": ["b.json"]
            })
        );
        let hold = Ask::ReviewHold {
            towers_dir: "/t".into(),
            name: "a.json".into(),
            text: "{}".into(),
        };
        assert_eq!(
            to_value(hold).unwrap(),
            json!({ "kind": "review-hold", "towersDir": "/t", "name": "a.json", "text": "{}" })
        );
    }
}
