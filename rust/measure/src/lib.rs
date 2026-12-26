//! The measuring library: everything here works on numbers it is given, in a building's own frame.

mod cloud;
mod differences;
mod draw;
mod errors;
mod frame;
mod grid;
mod ground;
mod mesh;
mod points;
mod profile;
mod report;
mod site;
mod support;
mod survey;

pub use cloud::{
    CLOSE_M, Cloud, OPEN_M, OUTLINE_REACH_M, STRAY_HEIGHT_SCALE, STRAY_LEAST_POINTS,
    STRAY_RADIUS_M, WALL_BELOW_TOP_M, WALL_WINDOW, not_stray,
};
pub use frame::Frame;
pub use grid::{CELL_M, EMPTY, GRID_MARGIN_M, Grid, HOLE_M, Mask};
pub use ground::Ground;
pub use mesh::{SECTION_NUDGE_M, Triangle, height_map, plan_outline, section, section_mask};
pub use points::Points;
pub use site::{LotInMap, Neighbour, NeighbourInMap, Site, SiteInMap};
