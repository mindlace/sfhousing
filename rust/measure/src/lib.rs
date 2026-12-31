//! The measuring library: everything here works on numbers it is given, in a building's own frame.

// the made scenes of tests/ are of `sfh_measure`, here too
#[cfg(test)]
extern crate self as sfh_measure;

mod chance;
mod cloud;
mod differences;
mod draw;
mod errors;
mod frame;
mod grid;
mod ground;
mod left_out;
mod mesh;
mod nearest;
mod outline;
mod patches;
mod points;
mod profile;
mod question;
mod report;
mod review;
mod site;
mod support;
mod survey;
mod triangles;
mod walls;

pub use cloud::{
    CLOSE_M, Cloud, OPEN_M, OUTLINE_REACH_M, STRAY_HEIGHT_SCALE, STRAY_LEAST_POINTS,
    STRAY_RADIUS_M, WALL_BELOW_TOP_M, WALL_WINDOW, not_stray,
};
pub use differences::{Difference, differences};
pub use draw::{
    BOUNDARY_COLOUR, MODEL_COLOUR, MOST_PIXELS, Picture, Scene, over_photo, patch_half_m,
    patch_on_photo, patch_on_survey, picture_heights, roof, round_beside, round_the_building,
    sheet, sheet_to_review, sides, slices, street,
};
pub use errors::{
    ERROR_CAP_M, Errors, LEAST_Z_M, MOST_NEAR_POINTS, MOST_POINTS, MOST_SAMPLES,
    MOST_SURFACE_SAMPLES, NEAREST_SAMPLES, ROOF_BELOW_TOP_M, SAMPLES_PER_M2, SIDES, STEP_M,
    SURFACE_FAR_M, SURFACE_LEAST_Z_M, SideOffsets, THIN_M, WALL_IN_CELLS, WALL_OUT_CELLS,
    WallsAndRoofs,
};
pub use frame::Frame;
pub use grid::{CELL_M, EMPTY, GRID_MARGIN_M, Grid, HOLE_M, Mask};
pub use ground::Ground;
pub use left_out::without_places;
pub use mesh::{
    MESH_REACH_M, MeshFault, SECTION_NUDGE_M, Triangle, cut_to, height_map, plan_outline,
    read_mesh, section, section_mask,
};
pub use patches::{
    AGREE_M, LEAST_PATCH_M2, NARROW_APART_M, Patch, PatchKind, PatchLimits, REVIEW_LIMITS,
    TRY_LIMITS, patches,
};
pub use points::Points;
pub use profile::{
    ANGLE_BIN_M, ANGLE_POINTS, ANGLE_SEARCH_DEG, ANGLE_STEP_DEG, Draft, LEAST_RING_M2,
    LINE_APART_M, LINE_BIN_M, LINE_HALF_WIDTH_M, MOST_LINES, RUN_GAP_M, RUN_LEAST_M, WallLine,
    WallsAsked, best_angle, draft, longest_side_angle, narrow_text, profile_text, wall_lines,
    walls_left_out, walls_text,
};
pub use question::BadQuestion;
pub use report::{MOST_PATCHES, Measured, Tried, Version, Versions, score_report, try_report};
pub use review::{NoLine, ToReview, WallOff, to_review};
pub use site::{BOUNDARY_M, LotInMap, Neighbour, NeighbourInMap, Site, SiteInMap};
pub use support::{
    BRINK_DROP_M, PAST_BAND_M, PAST_CELL_M, PAST_LEAST_M, PAST_LEAST_SAMPLES, RISE_STEP_M,
    ROOF_CLEAR_M, ROOF_GAP_M, ROOF_LEVEL_M, ROOF_PAST_M, SILENT_M, STEP_WINDOW, Support, WALL_LEAN,
    past_support,
};
pub use survey::{Question, answer};
pub use walls::{Reading, Unseen, Wall};
