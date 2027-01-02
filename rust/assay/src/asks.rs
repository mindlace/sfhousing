use std::path::PathBuf;

use serde::Serialize;
use sfh_measure::{Draft, Frame, Measured};

use crate::commands::words::{Reviewer, Said};
use crate::review::Packet;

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
    },
    /// Of the files of those names, or with no names of every file. The worker reads them.
    ScoreStale {
        towers_dir: PathBuf,
        names: Vec<String>,
    },
    ScoreWrite {
        towers_dir: PathBuf,
        name: String,
        text: String,
        measured: Measured,
        trees: Option<LeftOut>,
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
    /// Which of the two shapes the map draws, and why.
    ReviewDrawn {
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
    /// `text` is of the file that the packet is held to, and `date` the day of who asks.
    VerdictWrite {
        towers_dir: PathBuf,
        name: String,
        text: String,
        packet: Packet,
        verdict: Said,
        by: Reviewer,
        why: String,
        date: String,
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
    /// Whether it takes a few hundred megabytes, so that it gets no worker that is large already.
    pub(crate) fn needs_room(&self) -> bool {
        matches!(self, Ask::ScoreStale { .. })
    }

    /// What the worker does, as an error names it.
    pub(crate) fn work(&self) -> &'static str {
        match self {
            Ask::Find { .. } => "the search for a building",
            Ask::Site { .. } => "the reading of a building's site",
            Ask::Check { .. } => "the mesh check",
            Ask::Meshes { .. } => "the making of the meshes",
            Ask::ScoreHold { .. } => "the reading of what a score is held to",
            Ask::ScoreStale { .. } => "the search for scores that are out of date",
            Ask::ScoreWrite { .. } => "the writing of a score",
            Ask::Fold { .. } => "the folding of a shape file",
            Ask::ReviewHold { .. } => "the reading of what a review is held to",
            Ask::ReviewDrawn { .. } => "the reading of which shape is drawn",
            Ask::ReviewBeside { .. } => "the making of the neighbours' meshes",
            Ask::VerdictWrite { .. } => "the writing of a verdict",
            Ask::New { .. } => "the making of a shape file",
            Ask::List { .. } => "the list of buildings",
        }
    }
}

/// What was left out of the points as trees: how many places, and of the building's own points.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct LeftOut {
    pub places: usize,
    pub points: usize,
}

/// A shape: the plain one, which a program makes, or the file's.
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
        };
        assert_eq!(
            to_value(hold).unwrap(),
            json!({ "kind": "score-hold", "towersDir": "/t", "name": "a.json", "text": "{}" })
        );
        let stale = Ask::ScoreStale {
            towers_dir: "/t".into(),
            names: vec!["a.json".into()],
        };
        assert_eq!(
            to_value(stale).unwrap(),
            json!({ "kind": "score-stale", "towersDir": "/t", "names": ["a.json"] })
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
        let drawn = Ask::ReviewDrawn {
            towers_dir: "/t".into(),
            name: "a.json".into(),
            text: "{}".into(),
        };
        assert_eq!(
            to_value(drawn).unwrap(),
            json!({ "kind": "review-drawn", "towersDir": "/t", "name": "a.json", "text": "{}" })
        );
        // what `review` writes, of which the worker gets no more than a verdict takes
        let packet = json!({
            "bid": "b1", "evidence": "lidar",
            "hashes": { "shape": "aa", "outside": "bb", "points": "cc" },
            "patches": [{ "kind": "missing", "narrow": false, "areaM2": 9.5, "surveyTopM": 8.0,
                "modelTopM": 0.0, "bounds": [0.0, 1.0, 2.0, 3.0], "asked": true, "excused": true,
                "named": { "what": "tree", "share": 0.9 } }],
            "walls_off": [], "shared": []
        });
        let verdict = Ask::VerdictWrite {
            towers_dir: "/t".into(),
            name: "a.json".into(),
            text: "{}".into(),
            packet: serde_json::from_value(packet).unwrap(),
            verdict: Said::Fix,
            by: Reviewer::Agent,
            why: "a part is gone".into(),
            date: "2026-12-29".into(),
        };
        assert_eq!(
            to_value(verdict).unwrap(),
            json!({
                "kind": "verdict-write", "towersDir": "/t", "name": "a.json", "text": "{}",
                "packet": {
                    "bid": "b1", "evidence": "lidar",
                    "hashes": { "shape": "aa", "outside": "bb", "points": "cc" },
                    "patches": [{ "kind": "missing", "areaM2": 9.5, "bounds": [0.0, 1.0, 2.0, 3.0],
                        "asked": true, "excused": true, "named": { "what": "tree", "share": 0.9 } }],
                    "standIn": false
                },
                "verdict": "fix", "by": "agent", "why": "a part is gone", "date": "2026-12-29"
            })
        );
    }
}
