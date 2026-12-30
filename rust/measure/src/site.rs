use serde::Deserialize;

use crate::{Frame, Ground};

type Ring = Vec<[f64; 2]>;

/// Metres round its space that a building may stand on: `TOWERS.boundaryM` in
/// pipeline/solids-config.ts.
pub const BOUNDARY_M: f64 = 2.0;
/// The footprint's parts are widened by this to be joined: two that touch may meet in one corner
/// alone.
const TOUCH_M: f64 = 0.01;

/// Where a building stands, as the Node worker gives it: EPSG:7131, the field names of `TowerSite`
/// (pipeline/lib/towers/site.ts).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteInMap {
    pub bid: String,
    /// The building's ground above sea level.
    pub ground_m: f64,
    /// The survey's points less this stand on the footprint as it is drawn.
    pub shift: [f64; 2],
    /// Whether the outline's own move is only a guess.
    pub shift_doubted: bool,
    /// The footprint's middle: where a new file's frame starts.
    pub origin: [f64; 2],
    /// Every ring of the footprint, replaced buildings' too, read even-odd.
    pub footprint: Vec<Ring>,
    pub neighbours: Vec<NeighbourInMap>,
    /// The building's own lots.
    pub lots: Vec<LotInMap>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NeighbourInMap {
    pub bid: String,
    pub rings: Vec<Ring>,
    /// Its top above its ground.
    pub top_m: f64,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct LotInMap {
    pub id: String,
    pub rings: Vec<Ring>,
}

/// Where a building stands, in its frame.
#[derive(Debug, Clone, PartialEq)]
pub struct Site {
    pub bid: String,
    pub footprint: Ground,
    pub neighbours: Vec<Neighbour>,
    /// All the building's own lots as one ground.
    pub lots: Ground,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Neighbour {
    pub bid: String,
    pub ground: Ground,
    pub top_m: f64,
}

impl Site {
    /// The footprint and the lots together: `spaceOf` in pipeline/lib/towers/boundary.ts. The
    /// footprint's own courts are filled, those that its parts shut in where they touch too. Ground
    /// that the lots run round is not: a common lot runs round its neighbours' lots.
    pub fn space(&self) -> Ground {
        let whole = self.footprint.filled();
        let joined = whole.buffer(TOUCH_M);
        let without_courts = joined.filled();
        // joining rounds the corners, so the footprint stays as it is where that shuts no court in
        let shuts_in = without_courts.area() - joined.area() > TOUCH_M * TOUCH_M;
        let own = if shuts_in {
            without_courts.buffer(-TOUCH_M)
        } else {
            whole
        };
        own.union(&self.lots)
    }

    /// The ground `check` lets the building stand on: its space and `BOUNDARY_M` round it.
    pub fn boundary(&self) -> Ground {
        self.space().buffer(BOUNDARY_M)
    }
}

impl SiteInMap {
    pub fn in_frame(&self, frame: &Frame) -> Site {
        let ground = |rings: &[Ring]| {
            let turned: Vec<Ring> = rings
                .iter()
                .map(|ring| ring.iter().map(|at| frame.to_local(*at)).collect())
                .collect();
            Ground::from_rings(&turned)
        };
        Site {
            bid: self.bid.clone(),
            footprint: ground(&self.footprint),
            neighbours: self
                .neighbours
                .iter()
                .map(|neighbour| Neighbour {
                    bid: neighbour.bid.clone(),
                    ground: ground(&neighbour.rings),
                    top_m: neighbour.top_m,
                })
                .collect(),
            // each lot by itself, so that two on the same ground (homes of one building) stay ground
            lots: self
                .lots
                .iter()
                .map(|lot| ground(&lot.rings))
                .fold(Ground::from_rings(&[]), |all, lot| all.union(&lot)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SITE: &str = r#"{
        "bid": "b1", "groundM": 7.5, "shift": [0.4, -0.3], "shiftDoubted": true,
        "origin": [100.0, 200.0],
        "footprint": [[[100, 200], [110, 200], [110, 210], [100, 210]]],
        "neighbours": [
            {"bid": "b2", "rings": [[[112, 200], [114, 200], [114, 210], [112, 210]]], "topM": 9.5}
        ],
        "lots": [
            {"id": "0001002", "rings": [[[98, 198], [108, 198], [108, 212], [98, 212]]]},
            {"id": "0001003", "rings": [[[108, 198], [118, 198], [118, 212], [108, 212]]]}
        ]
    }"#;

    #[test]
    fn a_site_as_the_worker_gives_it_is_turned_into_the_frame() {
        let map: SiteInMap = serde_json::from_str(SITE).unwrap();
        assert_eq!((map.ground_m, map.shift), (7.5, [0.4, -0.3]));
        assert!(map.shift_doubted);
        assert_eq!(map.lots[1].id, "0001003");

        // a quarter turn: the map's north is the frame's +x, its west the frame's +y
        let site = map.in_frame(&Frame {
            origin: map.origin,
            angle_deg: 90.0,
        });
        assert_eq!(site.bid, "b1");
        assert!(site.footprint.contains([5.0, -5.0]));
        assert!(!site.footprint.contains([5.0, 5.0]));
        assert_eq!(
            (site.neighbours[0].bid.as_str(), site.neighbours[0].top_m),
            ("b2", 9.5)
        );
        assert!(site.neighbours[0].ground.contains([5.0, -13.0]));
        // both lots, joined where they meet
        assert!((site.lots.area() - 280.0).abs() < 1e-6);
        assert_eq!(site.lots.distance([5.0, -8.0]), 0.0);
    }
}
