//! A building's points of the City's LiDAR survey.

use rayon::prelude::*;
use serde::Serialize;
use sfh_measure::{Frame, Ground, Points, SiteInMap};

use crate::{Ept, Error, Result, from_7131, to_7131};

/// The survey of 2023.
pub const SURVEY_URL: &str =
    "https://s3-us-west-2.amazonaws.com/usgs-lidar-public/CA_SanFrancisco_1_B23/ept.json";

/// The classes the survey gives noise, low and high.
const NOISE: [u8; 2] = [7, 18];
/// Points this near the footprint are read.
const REACH_M: f64 = 12.0;
/// The margin about the box that nodes are chosen by, in EPSG:3857's metres.
const EDGE_M: f64 = 2.0;

/// A kind of evidence, as answers name it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EvidenceKind {
    Lidar,
}

/// The survey's points at most `REACH_M` from the footprint, in the frame: node by node in the
/// order of their keys, each in its file's order. They are moved by the building's shift, onto the
/// footprint as it is drawn. Nodes the cache lacks are downloaded into it.
pub fn survey_points(ept: &Ept, site: &SiteInMap, frame: &Frame) -> Result<Points> {
    let footprint = site.in_frame(frame).footprint;
    let (Some(bounds), Some(surveyed)) = (footprint.bounds(), surveyed_box(site)) else {
        return Ok(Points::default());
    };
    let reach = Reach {
        footprint,
        bounds: widened(bounds, REACH_M),
        surveyed,
    };
    let nodes: Vec<Points> = ept
        .nodes_for(reach.surveyed)?
        .par_iter()
        .map(|key| node_points(ept, key, site, frame, &reach))
        .collect::<Result<_>>()?;

    let count = nodes.iter().map(|node| node.xyz.len()).sum();
    let mut points = Points {
        xyz: Vec::with_capacity(count),
        noise: Vec::with_capacity(count),
    };
    for node in nodes {
        points.xyz.extend(node.xyz);
        points.noise.extend(node.noise);
    }
    Ok(points)
}

/// How many points the survey's nodes about the footprint hold: what `survey_points` has to read,
/// known from the hierarchy alone. More than it gives, since a node reaches past the building.
pub fn survey_count(ept: &Ept, site: &SiteInMap) -> Result<u64> {
    surveyed_box(site).map_or(Ok(0), |surveyed| ept.count_for(surveyed))
}

/// The box about what is within `REACH_M` of the footprint, where the survey has it, in EPSG:3857.
fn surveyed_box(site: &SiteInMap) -> Option<[f64; 4]> {
    let [x0, y0, x1, y1] = widened(Ground::from_rings(&site.footprint).bounds()?, REACH_M);
    let [dx, dy] = site.shift;
    Some(box_in_3857([x0 + dx, y0 + dy, x1 + dx, y1 + dy]))
}

/// What a point must lie in to be a building's.
struct Reach {
    /// In the frame, and the box of all within reach of it.
    footprint: Ground,
    bounds: [f64; 4],
    /// A box about it as the survey has it, in EPSG:3857.
    surveyed: [f64; 4],
}

fn node_points(
    ept: &Ept,
    key: &str,
    site: &SiteInMap,
    frame: &Frame,
    reach: &Reach,
) -> Result<Points> {
    let path = ept.node_path(key)?;
    let data = las::Reader::from_path(&path)
        .and_then(|mut reader| reader.read_all())
        .map_err(|why| Error::file(&path, why))?;
    let mut points = Points::default();
    let columns = data
        .x()
        .zip(data.y())
        .zip(data.z())
        .zip(data.classification());
    for (((x, y), z), class) in columns {
        if !within([x, y], reach.surveyed) {
            continue;
        }
        let [east, north] = to_7131(x, y);
        let at = frame.to_local([east - site.shift[0], north - site.shift[1]]);
        if !within(at, reach.bounds) || reach.footprint.distance(at) > REACH_M {
            continue;
        }
        let above = z - site.ground_m;
        points.xyz.push([at[0], at[1], above]);
        points.noise.push(NOISE.contains(&class));
    }
    Ok(points)
}

/// The box in EPSG:3857 that covers one in EPSG:7131, by its corners and the middles of its sides,
/// and `EDGE_M` more.
fn box_in_3857([x0, y0, x1, y1]: [f64; 4]) -> [f64; 4] {
    let (x, y) = ((x0 + x1) / 2.0, (y0 + y1) / 2.0);
    let around = [
        [x0, y0],
        [x1, y0],
        [x0, y1],
        [x1, y1],
        [x, y0],
        [x, y1],
        [x0, y],
        [x1, y],
    ]
    .map(from_7131);
    let none = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    let covering = around.iter().fold(none, |b, at| {
        [
            b[0].min(at[0]),
            b[1].min(at[1]),
            b[2].max(at[0]),
            b[3].max(at[1]),
        ]
    });
    widened(covering, EDGE_M)
}

fn widened([x0, y0, x1, y1]: [f64; 4], by: f64) -> [f64; 4] {
    [x0 - by, y0 - by, x1 + by, y1 + by]
}

fn within(at: [f64; 2], [x0, y0, x1, y1]: [f64; 4]) -> bool {
    at[0] >= x0 && at[0] <= x1 && at[1] >= y0 && at[1] <= y1
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;
    use std::sync::Arc;

    use serde::Deserialize;
    use tempfile::tempdir;

    use super::*;
    use crate::testing::Served;

    /// expected.json: what the Python was asked and what it read.
    #[derive(Deserialize)]
    struct Expected {
        request: Request,
        points: Vec<[f64; 3]>,
        noise: Vec<bool>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Request {
        bid: String,
        ground_m: f64,
        shift: [f64; 2],
        frame: RequestFrame,
        footprint: Vec<Vec<[f64; 2]>>,
    }

    #[derive(Deserialize)]
    struct RequestFrame {
        origin: [f64; 2],
        angle: f64,
    }

    #[test]
    fn a_made_survey_is_read_as_the_python_reads_it() {
        let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../golden/ept-box");
        let read = |name: &str| fs::read(folder.join(name)).unwrap();
        let base = SURVEY_URL.strip_suffix("/ept.json").unwrap();
        let served = Arc::new(Served::from_files([
            (SURVEY_URL.to_owned(), read("ept.json")),
            (
                format!("{base}/ept-hierarchy/0-0-0-0.json"),
                read("h/0-0-0-0.json"),
            ),
            (
                format!("{base}/ept-data/0-0-0-0.laz"),
                read("n/0-0-0-0.laz"),
            ),
        ]));
        let expected: Expected = serde_json::from_slice(&read("expected.json")).unwrap();
        let asked = expected.request;
        let site = SiteInMap {
            bid: asked.bid,
            ground_m: asked.ground_m,
            shift: asked.shift,
            shift_doubted: false,
            origin: asked.frame.origin,
            footprint: asked.footprint,
            neighbours: vec![],
            lots: vec![],
        };
        let frame = Frame {
            origin: asked.frame.origin,
            angle_deg: asked.frame.angle,
        };

        let cache = tempdir().unwrap();
        let ept = Ept::open(SURVEY_URL, cache.path(), served.clone()).unwrap();
        let points = survey_points(&ept, &site, &frame).unwrap();
        assert_eq!(points.xyz.len(), expected.points.len());
        for (ours, theirs) in points.xyz.iter().zip(&expected.points) {
            let apart = (0..3)
                .map(|i| (ours[i] - theirs[i]).powi(2))
                .sum::<f64>()
                .sqrt();
            assert!(apart < 0.001, "{ours:?} and {theirs:?}");
        }
        assert_eq!(points.noise, expected.noise);

        survey_points(&ept, &site, &frame).unwrap();
        assert_eq!(served.asked().len(), 3);

        // the made survey is one node
        let node = read_node_count(&read("h/0-0-0-0.json"));
        assert_eq!(survey_count(&ept, &site).unwrap(), node);
        assert!(node as usize >= points.xyz.len());
        let nowhere = SiteInMap {
            footprint: vec![],
            ..site
        };
        assert_eq!(survey_count(&ept, &nowhere).unwrap(), 0);
    }

    fn read_node_count(hierarchy: &[u8]) -> u64 {
        let counts: std::collections::HashMap<String, u64> =
            serde_json::from_slice(hierarchy).unwrap();
        counts["0-0-0-0"]
    }

    #[test]
    fn a_kind_of_evidence_has_its_name() {
        assert_eq!(
            serde_json::to_string(&EvidenceKind::Lidar).unwrap(),
            "\"lidar\""
        );
    }
}
